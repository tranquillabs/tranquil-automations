// RunManager — the runner's heart (ADR-0022): spawns each automation as a `deno run` child
// under computed permission flags, wires the token bridge, captures output into a persisted
// ring buffer, and owns cancel/timeout (protocol-level CANCEL → SIGTERM → SIGKILL).
const crypto = require("crypto");
const cp = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { Emitter } = require("atom");
const rpc = require("tranquil-rpc");
const {
  parseHeader,
  renderGrants,
  MissingHeaderError,
  CAPABILITY_KEYS,
  ENV_NAMES,
} = require("./permissions.js");
const { ensureConsent } = require("./consent.js");
const { MANUAL } = require("./triggers.js");
const { pickRunTab } = require("./run-tab.js");
const { isWebURL, webviewOf } = require("./browser-pages.js");

/** @typedef {import("../types/run-tab.ts").RunTab} RunTab */
/** @typedef {import("../types/run-prompts.ts").RunPrompts} RunPrompts */

/**
 * The workspace as a run starts: the item with focus, and the item showing in each pane of the
 * center and of every open dock.
 * @returns {import("../types/run-tab.ts").RunStartView}
 */
function runStartView() {
  const center = atom.workspace.getCenter();
  const containers = [center, atom.workspace.getLeftDock(), atom.workspace.getRightDock(), atom.workspace.getBottomDock()];
  /** @type {unknown[]} */
  const shownItems = [];
  for (const container of containers) {
    if (container !== center && !container.isVisible()) continue;
    for (const pane of container.getPanes()) {
      const item = pane.getActiveItem();
      if (item) shownItems.push(item);
    }
  }
  return { focusedItem: atom.workspace.getActivePaneItem(), shownItems };
}
const { resolveDeno, denoCacheDir } = require("./deno.js");
const { globalDenoConfigPath } = require("./deno-config-seed.js");
const { toastPrompts } = require("./run-prompts.js");
const { buildSelectionEntry } = require("./selection-entry.js");

/** @typedef {import("../types/run-manager.ts").RunState} RunState */

const MAX_RUNS = 100;
const MAX_OUTPUT = 64 * 1024;
const CANCEL_GRACE_MS = 2000;
const TERM_GRACE_MS = 1000;
const MAX_ACTIONS = 500; // per run, oldest dropped first

// The bootstrap module `deno run` executes (deno/main.ts); it loads the user script via
// TRANQUIL_ENTRY and exits when done, so open runtime sockets don't keep the run alive.
function bootstrapEntry() {
  return path.join(__dirname, "..", "deno", "main.ts");
}

// The app's CDP port — overridable via TRANQUIL_CDP_PORT (start.js honors the same variable),
// so the runner works inside instances not on :9222 (e.g. the smoke-test harness).
function cdpPort() {
  return process.env.TRANQUIL_CDP_PORT || "9222";
}

// A free localhost port for Deno's V8 inspector (ADR-0025). Asking the OS for an ephemeral port
// and immediately releasing it leaves a millisecond-wide race, which is the standard trade: the
// alternative, `--inspect-brk=127.0.0.1:0`, makes Deno pick the port but then only announces it on
// stderr — and `--quiet` (already in argv) suppresses that banner entirely, so there would be no
// way to discover it. Knowing the port up front is what lets us poll /json/list instead.
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class RunManager {
  constructor(state) {
    this.emitter = new Emitter();
    this.live = new Map(); // runId → { child, timeoutTimer, killTimers, finalState }
    // runId → what a run holds while it lives: its browser tab, captured as it started
    // (lib/run-tab.js), and how it asks and tells the person (lib/run-prompts.js). In memory
    // only, never on the saved record, and dropped when the run ends so no closed page is held.
    /** @type {Map<string, { tab: RunTab, prompts: RunPrompts }>} */
    this.held = new Map();
    // Toasts: how every run asks and tells, unless it brings its own (a workbook step does).
    this.toasts = toastPrompts(() => this.onShowRuns);
    // Restored runs from the last session: anything still in flight died with the window.
    // "paused" counts as in flight — a debug session stopped at a breakpoint (ADR-0025) has no
    // more chance of surviving a reload than a running one, and leaving it paused strands a row
    // whose Cancel button can never do anything, because its child is long gone.
    this.runs = ((state && state.runs) || []).map((r) =>
      r.state === "running" || r.state === "paused"
        ? { ...r, state: "cancelled", note: "window closed" }
        : r
    );
  }

  serialize() {
    return { runs: this.runs.slice(0, MAX_RUNS) };
  }

  onDidUpdate(cb) {
    return this.emitter.on("did-update", cb);
  }

  // A built-in script that ships in the SDK's own folder, next to the bootstrap (for example
  // SDK: Map Custom Parts). It runs like any automation: its own header, its own consent.
  static builtinScript(name) {
    return path.join(path.dirname(bootstrapEntry()), name);
  }

  // Resolves with a run's record once it has ended, whatever its final state.
  whenDone(runId) {
    const ended = (r) => r && r.runId === runId && r.state !== "running" && r.state !== "paused";
    return new Promise((resolve) => {
      const now = this.find(runId);
      if (ended(now)) return resolve(now);
      const sub = this.onDidUpdate((r) => {
        if (!ended(r)) return;
        sub.dispose();
        resolve(r);
      });
    });
  }

  // Fired once per run, right after it is spawned — the runs panel uses this to jump its
  // selection to the newest run instead of leaving the user on whatever they last clicked.
  onDidStartRun(cb) {
    return this.emitter.on("did-start-run", cb);
  }

  // Debug runs only (ADR-0025): the inspector is listening on this port and the child is
  // suspended, waiting to be attached to.
  onDidStartInspector(cb) {
    return this.emitter.on("did-start-inspector", cb);
  }

  find(runId) {
    return this.runs.find((r) => r.runId === runId) || null;
  }

  /**
   * The browser tab a run's `tabs.active()` acts on, captured as it started, or null once it ended.
   * @param {string} runId
   * @returns {RunTab | null}
   */
  startTab(runId) {
    return this.held.get(runId)?.tab ?? null;
  }

  /**
   * How a run asks the person a question and tells them things: its own, or toasts once it ended.
   * @param {string} runId
   * @returns {RunPrompts}
   */
  prompts(runId) {
    return this.held.get(runId)?.prompts ?? this.toasts;
  }

  // From the SDK over the run capability (ADR-0026): one page action, without values.
  recordAction(runId, entry) {
    const record = this.find(runId);
    if (!record) return;
    if (!record.actions) record.actions = [];
    const clip = (v, n) => (v == null ? undefined : String(v).slice(0, n));
    record.actions.push({
      at: Date.now(),
      verb: clip(entry && entry.verb, 40),
      target: clip(entry && entry.target, 200),
      site: clip(entry && entry.site, 200),
      outcome: clip(entry && entry.outcome, 40),
      ms: Number(entry && entry.ms) || 0,
    });
    if (record.actions.length > MAX_ACTIONS) record.actions.splice(0, record.actions.length - MAX_ACTIONS);
    this.emitter.emit("did-update", record);
  }

  // From context.result(): the JSON value the run hands back (size-checked SDK-side too).
  setResult(runId, value) {
    const record = this.find(runId);
    if (!record) return;
    const json = JSON.stringify(value);
    if (json === undefined || json.length > 64 * 1024) throw new Error("context.result() takes at most 64 KB of JSON");
    record.result = JSON.parse(json);
    this.emitter.emit("did-update", record);
  }

  // Is this script currently under the debugger (ADR-0025)? Read off the run records rather than
  // asking tranquil-debug, so the Run button can hide itself during a debug session without the
  // two packages knowing about each other.
  //
  // Answered from `this.live` — the child processes we are actually holding — and not from the
  // record's `state`. A `state` of "running"/"paused" is a claim that can outlive its process:
  // a child that dies without its exit handler landing leaves the record in flight forever, and
  // anything gated on it (the Run button) stays hidden for that file for the life of the window
  // with no way back.
  //
  // `this.live` is emptied on child exit, on spawn error, and wholesale on dispose(). cancel()
  // reaches it indirectly — it kills the child, whose exit handler does the delete — with a
  // SIGKILL backstop, so it cannot hang there either.
  isDebugging(scriptPath) {
    for (const runId of this.live.keys()) {
      const record = this.runs.find((r) => r.runId === runId);
      if (record && record.mode === "debug" && record.scriptPath === scriptPath) return true;
    }
    return false;
  }

  // Drop finished runs from the history. In-flight ones (running / paused, including a debug
  // session at a breakpoint) are KEPT: their record is the only handle on a live child — it is
  // what Cancel acts on and where streaming output lands — so removing it would strand the
  // process with no way to reach it. Returns how many were dropped.
  clearRuns() {
    const before = this.runs.length;
    this.runs = this.runs.filter((r) => r.state === "running" || r.state === "paused");
    const cleared = before - this.runs.length;
    if (cleared) this.emitter.emit("did-update", null);
    return cleared;
  }

  // Record a run that never started, so the reason survives the toast. A refusal — missing
  // permissions header, no Deno, declined consent — used to exist only as a notification that
  // auto-hid after a few seconds, leaving nothing to go back to. These land in the runs panel
  // like any other run, with the full message as their output.
  recordRefusal({ scriptPath, trigger, mode, state, title, detail }) {
    const record = {
      runId: crypto.randomUUID(),
      kind: "script",
      mode,
      inspectorPort: null,
      scriptPath,
      trigger,
      state,
      startedAt: Date.now(),
      endedAt: Date.now(),
      exitCode: null,
      output: detail ? `${title}\n\n${detail}\n` : `${title}\n`,
    };
    this.runs.unshift(record);
    if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS;
    this.emitter.emit("did-start-run", record);
    this.emitter.emit("did-update", record);
    return record;
  }

  // Spawn a run. `sourceOverride` (run-selection) is written to <scriptDir>/.runs/<runId>.ts
  // and deleted after — module resolution and stack traces stay honest. Resolves the runId,
  // or null when the run could not start (no deno, bad header, consent declined).
  // `tab` is a workbook step's: the tab showing to the workbook's right and its pane
  // (lib/workbook-tabs.js), which the run acts on instead of the tab in front. `prompts` is how
  // the run asks and tells the person: toasts, unless a workbook step passes its card's.
  async run({ scriptPath, sourceOverride, trigger = MANUAL, debug = false, checkParts = false, tab = null, prompts = this.toasts }) {
    // First, before consent or anything else can change what's in front.
    /** @type {RunTab} */
    const startTab = tab
      ? { ok: true, webview: tab.webview, pane: tab.pane }
      : pickRunTab(runStartView(), { webviewOf, isWebURL });
    const mode = debug ? "debug" : "run";
    const refuse = ({ state = "failed", title, detail }) => {
      const record = this.recordRefusal({ scriptPath, trigger, mode, state, title, detail });
      prompts.refused(title, detail, record.runId);
      return null;
    };

    const deno = await resolveDeno();
    if (!deno) {
      return refuse({
        title: "Deno not found",
        detail:
          "Install Deno (deno.land) or set its path in Settings › Packages › " +
          "tranquil-automations › Deno Path.",
      });
    }

    // Permissions always come from the FILE, never from a selection. Running a selection is a
    // REPL affordance — the fragment is part of this script, not a script of its own — and a
    // selection has no header, so parsing the override would refuse every REPL run and, worse,
    // invite people to paste a header into a fragment to change what it may do. The file is the
    // unit of trust: it is what the user read, what consent is keyed to, and what they approved.
    let fileSource;
    try {
      fileSource = fs.readFileSync(scriptPath, "utf8");
    } catch (e) {
      return refuse({ title: "Cannot read automation", detail: String(e.message || e) });
    }

    let header;
    try {
      header = parseHeader(fileSource);
    } catch (e) {
      return refuse({
        title:
          e instanceof MissingHeaderError
            ? `${path.basename(scriptPath)} declares no permissions`
            : `Bad permissions header in ${path.basename(scriptPath)}`,
        detail: String(e.message || e),
      });
    }

    if (!(await ensureConsent(scriptPath, header.grants, prompts))) {
      // Declined is a decision, not a failure — recorded as cancelled, and without a toast,
      // since the user just dismissed the prompt that asked.
      this.recordRefusal({
        scriptPath,
        trigger,
        mode,
        state: "cancelled",
        title: "Permissions not approved",
        detail: renderGrants(header.grants).join("\n"),
      });
      return null;
    }

    const scriptDir = path.dirname(scriptPath);
    const { port } = await rpc.ensureRunnerServer();
    const runId = crypto.randomUUID();
    this.held.set(runId, { tab: startTab, prompts });
    // `debug` widens the host-side auth/TTL windows: those timers keep running while the
    // inspector has the guest frozen, so a breakpoint hit during the handshake would otherwise
    // get the RPC bridge refused with 4001 (ADR-0025).
    const token = rpc.mintRunToken({
      runId,
      scriptPath,
      scriptDir,
      grants: header.grants,
      debug,
    });

    let entry = scriptPath;
    let tempEntry = null;
    if (sourceOverride != null) {
      const runsDir = path.join(scriptDir, ".runs");
      fs.mkdirSync(runsDir, { recursive: true });
      tempEntry = path.join(runsDir, `${runId}.ts`);
      // Carry the file's imports across, so a highlighted statement runs as a REPL line
      // rather than failing with "tabs is not defined".
      fs.writeFileSync(tempEntry, buildSelectionEntry(fileSource, sourceOverride), "utf8");
      entry = tempEntry;
    }

    const g = header.grants;
    const args = [
      "run",
      "--quiet",
      "--no-prompt",
      // Always Tranquil's own config, never a deno.json or package.json near the script: those
      // belong to whatever project happens to be open, not to Tranquil. An explicit --config
      // also stops Deno discovering them itself.
      "--config",
      globalDenoConfigPath(),
      `--allow-import=${["jsr.io:443", ...g.import].join(",")}`,
      // The RPC bridge is always reachable — it is how the host serves capabilities, and each is
      // gated on its own grant. The CDP port is NOT: reaching it means driving the browser inside
      // the user's signed-in sessions, so it requires `browser` (ADR-0025).
      `--allow-net=${[
        `127.0.0.1:${port}`,
        ...(g.tabs ? [`127.0.0.1:${cdpPort()}`, `localhost:${cdpPort()}`] : []),
        ...g.net,
      ].join(",")}`,
      `--allow-env=${[...ENV_NAMES, ...g.env].join(",")}`,
    ];
    // File access is declared or absent — there is no implicit grant for the script's own
    // directory. `read`/`write` used to mean "beyond your own folder", with scriptDir added
    // silently, which meant a header saying `none` still permitted writing next to the script.
    // Relative paths resolve against the script's directory, so a script names what it touches
    // (`write=output.md`, `write=results`); a bare "." is rejected in permissions.js because
    // Deno's path grants are recursive and it would restore the blanket.
    const resolvePaths = (paths) =>
      paths.map((p) => (path.isAbsolute(p) ? p : path.resolve(scriptDir, p)));

    // The two read paths Deno needs to LOAD the program, as opposed to anything the script reads:
    // the entry module (main.ts reaches it through a dynamic import, which is permission-checked)
    // and the SDK directory the entry statically imports `tranquil/automation` from. Verified
    // both are required — with only the entry, resolving the SDK import fails.
    //
    // Deliberately file- and package-scoped, never the script's directory: with just these,
    // reading or writing a sibling data file is still denied, so `files.read("input.txt")` needs
    // an explicit `read=input.txt`. These paths are the app's own code, not the user's data.
    const machineryRead = [entry, path.dirname(bootstrapEntry())];
    args.push(`--allow-read=${[...machineryRead, ...resolvePaths(g.read)].join(",")}`);
    // Nothing in the machinery writes, so write is purely what the header asked for; an empty
    // list omits the flag, which is Deno's default-deny.
    if (g.write.length) args.push(`--allow-write=${resolvePaths(g.write).join(",")}`);
    if (g.run.length) args.push(`--allow-run=${g.run.join(",")}`);
    // Debug runs (ADR-0025) start suspended so the host can attach and arm breakpoints before any
    // user code executes. The inspector socket is bound by Deno itself, not by the script, so it
    // needs no --allow-net grant.
    let inspectorPort = null;
    if (debug) {
      inspectorPort = await freePort();
      args.push(`--inspect-brk=127.0.0.1:${inspectorPort}`);
    }
    // The deno-run entry is the bootstrap; the user script rides in via TRANQUIL_ENTRY so the
    // bootstrap can exit the process when the script finishes (open sockets otherwise hang it).
    args.push(bootstrapEntry());

    const child = cp.spawn(deno, args, {
      cwd: scriptDir,
      env: {
        PATH: process.env.PATH || "/usr/bin:/bin",
        HOME: os.homedir(),
        DENO_DIR: denoCacheDir(),
        NO_COLOR: "1",
        TRANQUIL_RPC_URL: `ws://127.0.0.1:${port}`,
        TRANQUIL_RPC_TOKEN: token,
        TRANQUIL_RUN_ID: runId,
        TRANQUIL_SCRIPT_DIR: scriptDir,
        TRANQUIL_TRIGGER: trigger,
        TRANQUIL_CDP_PORT: cdpPort(),
        TRANQUIL_ENTRY: pathToFileURL(entry).href,
        // The capability grants this run holds, so the SDK can say "you need @permissions
        // browser" itself. It cannot detect this from the host stub: capnweb proxies property
        // access, so a missing capability is not observably undefined on the guest side — the
        // failure only surfaces as the host's own TypeError, relayed back.
        TRANQUIL_GRANTS: CAPABILITY_KEYS.filter((k) => header.grants[k]).join(","),
        // Enforced by the SDK before each action (ADR-0026): the sites it may act on, and a
        // parts check (write verbs check their targets and parts instead of acting).
        TRANQUIL_SITES: (header.grants.sites || []).join(","),
        TRANQUIL_CHECK_PARTS: checkParts ? "1" : "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const record = {
      runId,
      kind: "script", // engine runs (ADR-0023) will share this surface with kind "workflow"
      mode,
      // A selection run looks identical to a whole-file run everywhere it is reported, which is
      // how a stray selection — a double-click leaves one — silently runs two words instead of
      // the file, then fails with a ReferenceError pointing at a temp file named after a UUID.
      // Recording it lets the runs panel say so.
      selection: sourceOverride != null ? String(sourceOverride).trim().split("\n").length : 0,
      inspectorPort,
      scriptPath,
      trigger,
      state: "running",
      startedAt: Date.now(),
      endedAt: null,
      exitCode: null,
      output: "",
      checkParts: Boolean(checkParts),
      // What the script did, verb by verb (no values), and what it handed back (ADR-0026).
      actions: [],
      result: undefined,
    };
    this.runs.unshift(record);
    if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS;

    const liveEntry = { child, timeoutTimer: null, killTimers: [], finalState: null };
    this.live.set(runId, liveEntry);

    const append = (chunk) => {
      record.output += chunk.toString();
      if (record.output.length > MAX_OUTPUT) {
        record.output = "…[truncated]\n" + record.output.slice(record.output.length - MAX_OUTPUT);
      }
      this.emitter.emit("did-update", record);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    // Debug runs get no wall-clock timeout: the timer cannot tell "paused at a breakpoint" from
    // "hung", and the default 10 minutes would kill a session the moment someone reads their code.
    // The debug session owns its own attach watchdog instead.
    if (header.timeoutMs != null && !debug) {
      liveEntry.timeoutTimer = setTimeout(() => this.cancel(runId, "timed-out"), header.timeoutMs);
    }

    // A child that fails to spawn at all (bad deno path, ENOENT) emits "error" and NEVER "exit",
    // so without settling the record here it stays "running" for the life of the window: a row
    // whose Cancel can do nothing, and — before Run stopped depending on it — a debug run that
    // kept `isDebugging()` true forever. Settle it as failed; the exit handler is a no-op if it
    // does also fire, since the record is no longer in flight.
    child.on("error", (err) => {
      append(`spawn error: ${err.message}\n`);
      if (record.state !== "running" && record.state !== "paused") return;
      this.live.delete(runId);
      this.held.delete(runId);
      rpc.endRun(runId);
      if (tempEntry) fs.rmSync(tempEntry, { force: true });
      record.endedAt = Date.now();
      record.state = "failed";
      this.emitter.emit("did-update", record);
    });
    child.on("exit", (code) => {
      if (record.state !== "running" && record.state !== "paused") return;
      const l = this.live.get(runId);
      this.live.delete(runId);
      this.held.delete(runId);
      if (l) {
        clearTimeout(l.timeoutTimer);
        l.killTimers.forEach(clearTimeout);
      }
      rpc.endRun(runId);
      if (tempEntry) fs.rmSync(tempEntry, { force: true });

      record.endedAt = Date.now();
      record.exitCode = code;
      record.state = (l && l.finalState) || (code === 0 ? "succeeded" : "failed");
      this.emitter.emit("did-update", record);

      if (record.state === "failed") {
        const firstErrorLine =
          record.output.split("\n").find((ln) => /error/i.test(ln)) ||
          `exited with code ${code}`;
        // A selection that references something the file declares elsewhere fails with a bare
        // "x is not defined" against a UUID-named temp file. Say which of the two ran, and why
        // the name is missing, rather than leaving that to be inferred.
        const missing = record.selection && /(\w+) is not defined/.exec(record.output);
        const hint = record.selection
          ? `\n\nRan a selection (${record.selection} line${record.selection === 1 ? "" : "s"}), ` +
            `not the whole file.` +
            (missing
              ? ` A selection inherits the file's imports but not its variables, and "${missing[1]}" ` +
                `is defined elsewhere in the file — include its declaration, or clear the selection.`
              : ` Clear the selection to run the file.`)
          : "";
        // A script that imports the user's own module needs to declare it, like any file it reads:
        // Deno checks reads of every local module the runner loads after the bootstrap.
        const imported = /Requires read access to "([^"]+\.(?:ts|mts|tsx|js|mjs))"/.exec(record.output);
        const importHint = imported
          ? `\n\n${path.basename(imported[1])} is a module this script imports. Declare it in the ` +
            `header: @permissions read=${path.relative(scriptDir, imported[1]) || imported[1]}`
          : "";
        prompts.failed(
          `Automation failed: ${path.basename(scriptPath)}`,
          firstErrorLine.trim() + hint + importHint,
          runId
        );
      }
    });

    this.emitter.emit("did-start-run", record);
    if (debug) this.emitter.emit("did-start-inspector", { runId, port: inspectorPort, record });
    this.emitter.emit("did-update", record);
    return runId;
  }

  // Protocol-level cancel with a kill backstop: CANCEL frame → 2 s grace → SIGTERM → 1 s →
  // SIGKILL. `finalState` distinguishes user cancel from timeout in the record.
  //
  // `graceful: false` skips the CANCEL frame and goes straight to signals. That is the only
  // correct path for a run paused in the debugger: the frame is handled on the JS event loop,
  // which a paused V8 is not pumping, so it would sit unread until the kill timers fired anyway.
  // Resuming first is worse — it runs arbitrary user code with side effects, and can re-hit a
  // breakpoint and freeze again, making the outcome depend on timing.
  /**
   * @param {string} runId
   * @param {RunState} [finalState]
   * @param {{ graceful?: boolean }} [options]
   */
  cancel(runId, finalState = "cancelled", { graceful = true } = {}) {
    const l = this.live.get(runId);
    if (!l) {
      // No live child, but the record may still claim to be in flight — a run restored from a
      // previous window, or a child that died without its exit handler landing. Resolve the record
      // instead of returning silently, so Cancel is never a button that does nothing.
      const record = this.find(runId);
      if (record && (record.state === "running" || record.state === "paused")) {
        record.state = finalState;
        record.endedAt = record.endedAt || Date.now();
        this.held.delete(runId);
        this.emitter.emit("did-update", record);
        return true;
      }
      return false;
    }
    if (l.finalState) return true; // cancel already in flight
    l.finalState = finalState;

    const termAt = graceful ? CANCEL_GRACE_MS : 0;
    if (graceful) rpc.sendCancel(runId);
    l.killTimers.push(
      setTimeout(() => {
        try {
          l.child.kill("SIGTERM");
        } catch (e) {
          /* already gone */
        }
      }, termAt),
      setTimeout(() => {
        try {
          l.child.kill("SIGKILL");
        } catch (e) {
          /* already gone */
        }
      }, termAt + TERM_GRACE_MS)
    );
    return true;
  }

  // The debug session reports pause/resume so the runs panel can distinguish a session stopped at
  // a breakpoint from one that is merely slow — without this, a paused run reads as "running"
  // forever. Purely presentational; the run's real lifecycle is still the child process.
  setPaused(runId, paused) {
    const record = this.find(runId);
    if (!record || (record.state !== "running" && record.state !== "paused")) return;
    const next = paused ? "paused" : "running";
    if (record.state === next) return;
    record.state = next;
    this.emitter.emit("did-update", record);
  }

  dispose() {
    for (const [runId, l] of this.live) {
      clearTimeout(l.timeoutTimer);
      l.killTimers.forEach(clearTimeout);
      try {
        l.child.kill("SIGKILL");
      } catch (e) {
        /* already gone */
      }
      rpc.endRun(runId);
    }
    this.live.clear();
    this.emitter.dispose();
  }
}

module.exports = RunManager;
