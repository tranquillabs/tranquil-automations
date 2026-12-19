// The workbook view's work that needs Node or Pulsar (ADR-0030, ADR-0032): reading a workbook,
// checking the paths it names, watching the files it shows, opening its links, and the person's
// actions: running a step, ticking a box, sending a message. It draws nothing. The view gets it
// as a prop and calls it directly, in the same window: watchWorkbook calls back with a model to
// draw, and every action writes the workbook, whose change brings the next model. So the
// person's edits, an LLM's and Tranquil's own reach the view the same way.
//
// Pulsar, the run manager and the package's run text and permission parsing are passed in
// (ServiceDeps), so this is typed against just what it uses and tested with stand-ins.
import fs from "node:fs";
import path from "node:path";
import { classifyLink } from "../common/core.ts";
import { ANY_SITE, sitesAllow, webURL } from "tranquil-automations/deno/sites.ts";
import { workbookName } from "tranquil-automations/deno/workbook-file.ts";
import {
  createWorkbook as makeWorkbook,
  findTemplates,
  hashOf,
  messageOf,
  readCapped,
  resolveInProject,
  writeDoc,
} from "./disk.ts";
import * as format from "./format/index.ts";
import { can, next } from "./run-machine.ts";
import * as signatures from "./signatures.ts";
import type { Block, BlockAttrs, Doc } from "./types/format.ts";
import type { Resolved } from "./types/disk.ts";
import type { ActivePhase, RunEvent, RunPhase } from "./types/run-machine.ts";
import type { Question, RunPrompts } from "tranquil-automations/types/run-prompts.ts";
import type {
  BlockModel,
  Disposable,
  EntryModel,
  FileModel,
  Grants,
  NoticeModel,
  OriginModel,
  OutputModel,
  OutputState,
  RunModel,
  RunRecord,
  RunState,
  ScriptModel,
  ServiceDeps,
  StepPages,
  TemplateEntry,
  WorkbookModel,
  WorkbookService,
} from "./types/service.ts";

const DEBOUNCE_MS = 75;
// How many of a run's notices its card keeps: the newest. The run's output holds them all.
const MAX_NOTICES = 20;
const CUT_NOTE = "\n… (cut at 64 KB)";
const RESULT_MARK = "Result:\n";
const TONES: Readonly<Partial<Record<OutputState, OutputModel["tone"]>>> = {
  succeeded: "success",
  failed: "error",
  "timed-out": "error",
  "not-started": "warning",
};

/**
 * The state an output block records, read from the workbook file: one of the runner's (each has a
 * label), "not-started", or null for anything else, which is shown as written.
 */
function outputState(raw: string, labels: Readonly<Record<RunState, string>>): OutputState | null {
  if (raw === "not-started") return raw;
  const isRunState = (s: string): s is RunState => Object.hasOwn(labels, s);
  return isRunState(raw) ? raw : null;
}

function timeOf(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// A run card's permissions in a few plain words; the full list is the tooltip.
function grantSummary(grants: Grants): string {
  const parts: string[] = [];
  if (grants.browser) parts.push("controls the browser");
  else {
    if (grants["page-js"]) parts.push("runs code in pages");
    if (grants.submit) parts.push("submits forms");
    else if (grants.forms) parts.push("fills forms");
    else if (grants.tabs) parts.push("reads pages");
  }
  if (grants.tabs) parts.push((grants.sites || []).length ? (grants.sites || []).join(", ") : "any site");
  if (grants.read.length) parts.push("reads files");
  if (grants.write.length) parts.push("writes files");
  if (grants.net.length) parts.push("uses the network");
  if (grants.run.length) parts.push("runs commands");
  if (grants.clipboard) parts.push("uses the clipboard");
  return parts.length ? parts.join(" · ") : "no permissions";
}

const firstLine = (text: string) => (String(text).split("\n").find((l) => l.trim()) || "").trim();

/** A signed output's body split into its text and its result, when it has one. */
function splitResult(block: Block): { text: string; result?: unknown; hasResult: boolean } {
  if (block.attrs.result !== "1") return { text: block.body, hasResult: false };
  const at = block.body.startsWith(RESULT_MARK) ? 0 : block.body.lastIndexOf(`\n\n${RESULT_MARK}`);
  if (at < 0) return { text: block.body, hasResult: false };
  const json = block.body.slice(at + (at === 0 ? 0 : 2) + RESULT_MARK.length);
  try {
    return { text: block.body.slice(0, at), result: JSON.parse(json), hasResult: true };
  } catch {
    return { text: block.body, hasResult: false };
  }
}

/** What a step's run is asking and has told the person, for its card to show while it runs. */
interface LiveRun {
  /** The questions waiting for an answer, by number. `settle` answers one and takes it down. */
  questions: Map<number, { question: Question; settle(yes: boolean): void }>;
  notices: NoticeModel[];
}

/** A step's script, read: where it is, its text and its hash, or why it can't run. */
type StepScript = { refused: string; abs?: string } | {
  refused?: undefined;
  abs: string;
  text: string;
  truncated: boolean;
  hash: string;
};

export function createWorkbookService(deps: ServiceDeps): WorkbookService {
  const { pulsar } = deps;
  let key: Uint8Array | null = null;
  const signingKey =
    () => (key ??= signatures.loadKey(path.join(pulsar.getConfigDirPath(), "workbook-signing.key")));

  // Each step's run phase (run-machine.ts), by workbook and step id; a step not listed is idle. And
  // the redraw of every open view, by workbook.
  const phases = new Map<string, ActivePhase>();
  const redraws = new Map<string, Set<() => void>>();
  const runKey = (filePath: string, id: string) => `${filePath}\n${id}`;
  const phaseOf = (k: string): RunPhase => phases.get(k) ?? "idle";
  const redraw = (filePath: string) => redraws.get(filePath)?.forEach((fn) => fn());

  // Each step's run as its card shows it beyond its phase, by workbook and step id, from Run to
  // the run's output. And a count of the questions asked, so each has its own number.
  const live = new Map<string, LiveRun>();
  let asked = 0;

  /**
   * How a step's run asks the person a question and tells them things: in the step's card
   * (lib/run-prompts.js has the toasts every other run uses). A question nobody can see a card
   * for is answered no: one asked with no view open on the workbook, or after the run is over.
   */
  function cardPrompts(filePath: string, k: string): RunPrompts {
    return {
      ask(question) {
        const run = live.get(k);
        if (!run || !redraws.get(filePath)?.size) return { answer: Promise.resolve(false), close() {} };
        const number = ++asked;
        let resolve: (yes: boolean) => void = () => {};
        const answer = new Promise<boolean>((r) => (resolve = r));
        const settle = (yes: boolean) => {
          if (!run.questions.delete(number)) return; // answered already
          resolve(yes);
          redraw(filePath);
        };
        run.questions.set(number, { question, settle });
        redraw(filePath);
        // A question nobody sees counts as a no when its time runs out.
        deps.showWorkbook(filePath);
        return { answer, close: () => settle(false) };
      },
      notify(level, message) {
        const run = live.get(k);
        if (!run) return;
        run.notices.push({ level, message });
        if (run.notices.length > MAX_NOTICES) run.notices.shift();
        redraw(filePath);
      },
      // The output under the step says both.
      refused() {},
      failed() {},
    };
  }

  /** Answers no to every question a run is still asking: the run is over, or nobody can see its card. */
  function closeQuestions(run: LiveRun): void {
    for (const { settle } of [...run.questions.values()]) settle(false);
  }

  /** Moves a step's run on by `event`, and redraws. `runStep` sends only events the table allows. */
  function advance(filePath: string, k: string, event: RunEvent): void {
    const from = phaseOf(k);
    const to = next(from, event);
    if (to === null) throw new Error(`A step's run can't go from ${from} on ${event}.`);
    if (to === "idle") phases.delete(k);
    else phases.set(k, to);
    redraw(filePath);
  }

  // The project folder that holds the workbook, or its own folder outside any project. Every path
  // the workbook names must stay inside it.
  function resolve(filePath: string, rel: string | null | undefined, opts?: { ext?: string }): Resolved {
    const [root] = pulsar.project.relativizePath(filePath);
    return resolveInProject(root || path.dirname(filePath), filePath, rel, opts);
  }

  /** Whether an editor holds unsaved changes to this workbook, which a write would clash with. */
  const locked = (filePath: string) =>
    pulsar.workspace.getTextEditors().some((e) => e.getPath() === filePath && e.isModified());

  function stepScript(filePath: string, block: Block): StepScript {
    if (!block.stepOk) return { refused: "This step can't run until the problem above is fixed." };
    const res = resolve(filePath, block.path, { ext: ".ts" });
    if (!res.ok) return { refused: `This step can't run: ${res.reason}.` };
    const read = readCapped(res.abs);
    if (!read.ok) {
      return {
        abs: res.abs,
        refused: read.missing ? `The script ${block.path} doesn't exist.` : read.reason,
      };
    }
    return { abs: res.abs, text: read.text, truncated: read.truncated, hash: hashOf(read.text) };
  }

  /**
   * A browser step's pages: what its card can open to the workbook's right, and whether what
   * shows there is a page the step may act on (the SDK's own rule, deno/sites.ts). Undefined for
   * a step with no browser grant, which can make no browser call. The card opens the page the
   * run block names with `page=`, which must be on one of the script's `sites=`; without it, one
   * page per site, or a blank browser tab for `sites=*`.
   */
  function stepPages(filePath: string, block: Block, grants: Grants): StepPages | undefined {
    if (!grants.tabs) return undefined;
    const sites = grants.sites ?? [];
    const anySite = sites.includes(ANY_SITE);
    let open: StepPages["open"];
    const named = block.attrs.page;
    if (named !== undefined) {
      const page = webURL(named);
      if (!page) {
        return { open: [], blocked: `This step's page= isn't a web address (http or https): ${named}` };
      }
      if (!sitesAllow(sites, page.href)) {
        return {
          open: [],
          blocked: `This step's page is on ${page.hostname}, and its script may act only on ${sites.join(", ")}.`,
        };
      }
      open = [{ label: `Open ${page.host}${page.pathname === "/" ? "" : page.pathname}`, url: page.href }];
    } else if (anySite) {
      open = [{ label: "Open browser", url: null }];
    } else {
      // `*.example.com` includes example.com itself, which is the page to start from.
      open = sites.map((site) => site.startsWith("*.") ? site.slice(2) : site)
        .map((host) => ({ label: `Open ${host}`, url: `https://${host}/` }));
    }
    const right = deps.tabs.rightTab(filePath);
    if (!right) return { open, blocked: "This step uses the browser. Open its page with the button above." };
    if (sitesAllow(sites, right.url)) return { open, blocked: null };
    return {
      open,
      blocked: anySite
        ? "This step works on any web page. Go to one in the tab to the right."
        : `This step works on ${sites.join(", ")}. Open it with the button above.`,
    };
  }

  // A step: its script, what it may do, its source, and where it stands (StepState). A step that
  // can't run says so even mid-run (its script was deleted, say); a template's step shows what it
  // would run, and no pages, since it never runs; a step in a run shows its phase; otherwise its
  // last output says whether the script changed since.
  function runModel(
    filePath: string,
    block: Block,
    outputs: Map<string, Block>,
    watch: Set<string>,
    template: boolean,
  ): RunModel {
    const now = block.id === undefined ? undefined : live.get(runKey(filePath, block.id));
    const run = {
      kind: "run" as const,
      key: `run:${block.id}`,
      id: block.id,
      path: block.path || null,
      prompts: Array.from(now?.questions ?? [], ([number, { question }]) => ({ number, ...question })),
      notices: now ? [...now.notices] : [],
    };
    const read = stepScript(filePath, block);
    if (read.abs) watch.add(read.abs);
    if (read.refused !== undefined) return { ...run, state: { kind: "refused", reason: read.refused } };
    let grants: ScriptModel["grants"];
    let pages: StepPages | undefined;
    try {
      const g = deps.parseHeader(read.text).grants;
      grants = { summary: grantSummary(g), detail: deps.renderGrants(g).join("\n"), error: false };
      if (!template) pages = stepPages(filePath, block, g);
    } catch (e) {
      grants = { summary: "no valid permission header", detail: messageOf(e), error: true };
    }
    const script: ScriptModel = { grants, source: read.text + (read.truncated ? CUT_NOTE : ""), pages };
    if (template) return { ...run, state: { kind: "template", script } };
    const phase = block.id === undefined ? "idle" : phaseOf(runKey(filePath, block.id));
    if (phase !== "idle") return { ...run, state: { kind: "running", phase, script } };
    const last = block.id ? outputs.get(block.id) : undefined;
    if (!last) return { ...run, state: { kind: "new", script } };
    const changed = last.attrs.hash !== read.hash || decodeURI(last.attrs.script || "") !== block.path;
    return { ...run, state: { kind: changed ? "changed" : "current", script } };
  }

  // A live view of a data file the workbook names, collapsed to one line.
  function fileModel(filePath: string, block: Block, watch: Set<string>): FileModel {
    const file: FileModel = {
      kind: "file",
      key: `file:${block.path}`,
      path: block.path || null,
      state: "",
      error: false,
    };
    const res = resolve(filePath, block.path);
    if (!res.ok) return { ...file, state: res.reason, error: true };
    watch.add(res.abs);
    const read = readCapped(res.abs);
    if (!read.ok) return { ...file, state: read.missing ? "not written yet" : read.reason };
    return {
      ...file,
      state: `changed ${timeOf(read.mtimeMs)}`,
      text: read.text + (read.truncated ? CUT_NOTE : ""),
    };
  }

  interface DrawContext {
    outputs: Map<string, Block>;
    watch: Set<string>;
    newestThread: Set<number>;
    /** The workbook is a template, whose steps don't run. */
    template: boolean;
  }

  function blockModel(filePath: string, block: Block, index: number, ctx: DrawContext): BlockModel {
    if (block.kind === "run") return runModel(filePath, block, ctx.outputs, ctx.watch, ctx.template);
    if (block.kind === "file") return fileModel(filePath, block, ctx.watch);
    const at = Date.parse(block.attrs.at || "");
    const time = Number.isNaN(at) ? "" : timeOf(at);
    if (block.kind === "reply") {
      const reply: EntryModel = {
        kind: "reply",
        key: `reply:${index}`,
        time,
        summary: firstLine(block.body),
        body: block.body,
        startOpen: ctx.newestThread.has(index),
      };
      return reply;
    }
    if (!signatures.verify(signingKey(), block)) {
      return { kind: "unverified", label: `${block.kind} · not written by Tranquil`, body: block.body };
    }
    if (block.kind === "message") {
      return {
        kind: "message",
        key: `message:${index}`,
        time,
        summary: firstLine(block.body),
        body: block.body,
        startOpen: ctx.newestThread.has(index),
      };
    }
    const raw = block.attrs.state || "";
    const state = outputState(raw, deps.stateLabels);
    const { text, result, hasResult } = splitResult(block);
    return {
      kind: "output",
      key: `output:${block.id}`,
      script: path.basename(decodeURI(block.attrs.script || "")),
      state: state === null ? raw : state === "not-started" ? "not started" : deps.stateLabels[state],
      tone: (state && TONES[state]) ?? "surface",
      time,
      duration: block.attrs.ms ? deps.formatDuration(Number(block.attrs.ms)) : "",
      text,
      result,
      hasResult,
    };
  }

  /**
   * The template a workbook says it was made from (`from:` and `from-hash:`), and whether that
   * template is still as it was. The template joins the files whose change redraws the workbook.
   */
  function originOf(filePath: string, doc: Doc, watch: Set<string>): OriginModel | null {
    const origin = format.originOf(doc);
    if (!origin) return null;
    const name = workbookName(path.basename(origin.path));
    const res = resolve(filePath, origin.path);
    if (!res.ok) return { name, state: "missing" };
    watch.add(res.abs);
    try {
      return { name, state: hashOf(fs.readFileSync(res.abs, "utf8")) === origin.hash ? "unchanged" : "changed" };
    } catch {
      return { name, state: "missing" };
    }
  }

  /** What the view draws for a workbook, and every file whose change should redraw it. */
  function readWorkbook(filePath: string): { model: WorkbookModel; watch: Set<string> } {
    const title = path.basename(filePath);
    const watch = new Set([filePath]);
    let text: string;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch (e) {
      return { model: { title, error: `Can't read this workbook: ${messageOf(e)}` }, watch };
    }
    const doc = format.parseDoc(text);
    const isLocked = locked(filePath);

    // Each step's latest output that Tranquil signed, for "changed since this run".
    const outputs = new Map<string, Block>();
    for (const b of doc.blocks) {
      if (b.kind === "output" && b.id && signatures.verify(signingKey(), b)) outputs.set(b.id, b);
    }
    // The newest message and the reply right after it start open; older ones show one line.
    const newestThread = new Set<number>();
    const lastMessage = doc.blocks.map((b) => b.kind).lastIndexOf("message");
    if (lastMessage >= 0) {
      newestThread.add(lastMessage);
      if (doc.blocks[lastMessage + 1]?.kind === "reply") newestThread.add(lastMessage + 1);
    }
    const template = format.templateOf(doc);
    const ctx: DrawContext = { outputs, watch, newestThread, template: template !== null };
    return {
      model: {
        title: doc.title || title,
        warnings: [...doc.warnings, ...(template?.problems ?? []).map((problem) => `template: ${problem}`)],
        locked: isLocked,
        tasks: doc.tasks.map((t) => t.checked),
        tree: doc.tree,
        blockStarts: doc.blocks.map((b) => b.start),
        blocks: doc.blocks.map((b, i) => blockModel(filePath, b, i, ctx)),
        template: template && {
          inputs: template.inputs.map(({ id, label, required, choices, default: preset }) => ({
            id,
            label,
            required,
            value: preset || choices[0] || "",
            choices,
          })),
        },
        origin: template ? null : originOf(filePath, doc, watch),
      },
      watch,
    };
  }

  function watchWorkbook(filePath: string, onModel: (model: WorkbookModel) => void): () => void {
    const watchers = new Map<string, fs.FSWatcher>(); // folder → watcher
    let watched = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    function draw() {
      if (stopped) return;
      const { model, watch } = readWorkbook(filePath);
      watched = watch;
      const folders = new Set(Array.from(watch, (p) => path.dirname(p)));
      for (const [dir, w] of watchers) {
        if (!folders.has(dir)) {
          w.close();
          watchers.delete(dir);
        }
      }
      for (const dir of folders) {
        if (watchers.has(dir)) continue;
        try {
          watchers.set(
            dir,
            fs.watch(dir, (_event, name) => {
              if (!name || watched.has(path.join(dir, String(name)))) later();
            }),
          );
        } catch {
          // A folder that doesn't exist yet is watched once a later draw finds it.
        }
      }
      onModel(model);
    }
    function later() {
      clearTimeout(timer);
      timer = setTimeout(draw, DEBOUNCE_MS);
    }

    if (!redraws.has(filePath)) redraws.set(filePath, new Set());
    redraws.get(filePath)?.add(later);
    // observeTextEditors calls back for the editors already open before it returns.
    const subscriptions: Disposable[] = [];
    subscriptions.push(pulsar.workspace.observeTextEditors((editor) => {
      if (editor.getPath() === filePath) subscriptions.push(editor.onDidChangeModified(later));
    }));
    // A browser step's Run follows the page showing to the workbook's right.
    subscriptions.push(deps.tabs.onDidChange(later));

    // The first draw comes just after this returns, outside the caller's own update.
    queueMicrotask(draw);
    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const w of watchers.values()) w.close();
      watchers.clear();
      redraws.get(filePath)?.delete(later);
      for (const s of subscriptions) s.dispose();
      // The last view of this workbook closed: nobody can answer what its steps are asking.
      if (!redraws.get(filePath)?.size) {
        for (const [k, run] of live) if (k.startsWith(`${filePath}\n`)) closeQuestions(run);
      }
    };
  }

  /**
   * Writes an edit to the workbook, or says why it can't. Returns whether it was written. A
   * template is left as it is, whatever asked: workbooks are made from it, and it records nothing.
   */
  function write(filePath: string, edit: (text: string) => string | null): boolean {
    if (locked(filePath)) {
      pulsar.notifications.addWarning("Save or discard the workbook's unsaved changes first", {
        detail:
          "It's open in an editor with changes that aren't saved, and Tranquil's write would clash with them.",
        dismissable: true,
      });
      return false;
    }
    let template = false;
    const result = writeDoc(filePath, (text) => {
      template = format.isTemplate(format.parseDoc(text));
      return template ? null : edit(text);
    });
    if (!result.ok) {
      pulsar.notifications.addError("Couldn't write the workbook", {
        detail: result.reason,
        dismissable: true,
      });
    }
    return result.ok && !template;
  }

  /** A signed block's text. */
  function signedBlock(
    kind: "output" | "message",
    id: string | undefined,
    attrs: BlockAttrs,
    body: string,
  ): string {
    const present = Object.fromEntries(
      Object.entries(attrs).filter((e): e is [string, string] => e[1] !== undefined),
    );
    const text = format.blockBody(body);
    const sig = signatures.sign(signingKey(), kind, id, present, text);
    return format.blockText(kind, id, { ...present, sig }, text);
  }

  /**
   * A step's run block as the workbook holds it now, or null: with a notice when the workbook
   * can't be read, and without one for a template, whose steps don't run or open pages.
   */
  function stepBlock(filePath: string, stepId: string): Block | null {
    let text: string;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch (e) {
      pulsar.notifications.addError("Couldn't read the workbook", {
        detail: messageOf(e),
        dismissable: true,
      });
      return null;
    }
    const doc = format.parseDoc(text);
    if (format.isTemplate(doc)) return null;
    return doc.blocks.find((b) => b.kind === "run" && b.id === stepId) ?? null;
  }

  /** A step's pages as they stand now; undefined too for a header that doesn't parse. */
  function pagesNow(filePath: string, block: Block, source: string): StepPages | undefined {
    try {
      return stepPages(filePath, block, deps.parseHeader(source).grants);
    } catch {
      return undefined; // the run manager refuses a bad header, and says why
    }
  }

  /**
   * Opens the page of a step's `index`-th open button to the workbook's right. The page is read
   * again from the workbook and the script, never taken from the view.
   */
  function openPage(filePath: string, stepId: string, index: number): void {
    const block = stepBlock(filePath, stepId);
    if (!block) return;
    const script = stepScript(filePath, block);
    if (script.refused !== undefined) return;
    const page = pagesNow(filePath, block, script.text)?.open[index];
    if (page) deps.tabs.open(filePath, page.url);
  }

  /**
   * Runs a step, as the person who clicked Run, and writes its signed output under it. The
   * script's hash is taken now, so the output records the version that ran. Each stage sends the
   * run machine an event (run-machine.ts); a click the step's phase doesn't allow, such as a
   * second one while it runs, does nothing.
   */
  async function runStep(filePath: string, stepId: string): Promise<void> {
    const k = runKey(filePath, stepId);
    const runManager = deps.runManager();
    if (!can(phaseOf(k), "run") || !runManager || locked(filePath)) return;
    const block = stepBlock(filePath, stepId);
    if (!block || !block.path) return;
    const script = stepScript(filePath, block);
    if (script.refused !== undefined) return;
    // A browser step runs on the tab showing to the workbook's right, and only when its page is
    // one the script may act on.
    const pages = pagesNow(filePath, block, script.text);
    if (pages?.blocked) return;
    const tab = pages ? deps.tabs.rightTab(filePath)?.target : undefined;

    live.set(k, { questions: new Map(), notices: [] });
    advance(filePath, k, "run");
    const trigger = deps.workbookTrigger(filePath);
    const startedAt = Date.now();
    // A run that's refused (no Deno, a bad header, declined consent) resolves null; its record
    // arrives first, through onDidStartRun. A run that can't even be set up throws. (A holder,
    // since the callback sets it.)
    const refusal: { record: RunRecord | null } = { record: null };
    const sub = runManager.onDidStartRun((r) => {
      if (!refusal.record && r.trigger === trigger && r.scriptPath === script.abs && r.state !== "running") {
        refusal.record = r;
      }
    });
    let runId: string | null = null;
    let record: RunRecord | null = null;
    let failure: string | null = null;
    try {
      runId = await runManager.run({ scriptPath: script.abs, trigger, tab, prompts: cardPrompts(filePath, k) });
    } catch (e) {
      failure = messageOf(e);
    } finally {
      sub.dispose();
    }
    if (runId !== null) {
      advance(filePath, k, "started");
      try {
        record = await runManager.whenDone(runId);
      } catch (e) {
        failure = messageOf(e);
      }
    }
    advance(filePath, k, failure !== null ? "threw" : record ? "ended" : "refused");

    // Back to idle however the write ends, a throw included (the signing key is read here).
    let written = false;
    try {
      const said = record ? deps.runText(record) : refusal.record?.output || failure || "The run didn't start.";
      const attrs: BlockAttrs = {
        script: encodeURI(block.path),
        hash: script.hash,
        state: record ? record.state : "not-started",
        at: new Date(record ? record.startedAt : startedAt).toISOString(),
        ms: record?.endedAt ? String(record.endedAt - record.startedAt) : undefined,
        result: record && record.result !== undefined ? "1" : undefined,
      };
      written = write(filePath, (now) => {
        // Kept to the workbook's own limit, as its front matter says it now.
        const body = format.capOutput(said, format.parseDoc(now).outputLimit);
        return format.setOutput(now, stepId, signedBlock("output", stepId, attrs, body));
      });
    } finally {
      // The card's questions and notices go with the run: the output holds what it told.
      const run = live.get(k);
      live.delete(k);
      if (run) closeQuestions(run);
      advance(filePath, k, written ? "written" : "writeFailed");
    }
  }

  /** Answers question `number` of a step's run, if it is still being asked. */
  function answerPrompt(filePath: string, stepId: string, number: number, yes: boolean): void {
    live.get(runKey(filePath, stepId))?.questions.get(number)?.settle(yes);
  }

  /** Ticks or unticks task `index`, unless it changed since the person saw it. */
  function toggleTask(filePath: string, index: number, wasChecked: boolean): void {
    write(filePath, (text) => format.toggleTask(text, index, wasChecked));
  }

  /** Adds the person's signed message: at the end, or under a step when it's about one. */
  function sendMessage(filePath: string, text: string, stepId?: string | null): boolean {
    const body = String(text).replace(/\r\n?/g, "\n").trim();
    if (!body) return false;
    const block = signedBlock("message", undefined, { at: new Date().toISOString() }, body);
    return write(filePath, (now) => format.insertMessage(now, block, stepId || undefined));
  }

  // Links never navigate the window. Web links open in a browser tab; relative links open in
  // Tranquil if they stay in the project; anything else does nothing.
  function openLink(filePath: string, href: string): void {
    const link = classifyLink(href);
    if (link.kind === "web") {
      pulsar.workspace.open(link.url);
    } else if (link.kind === "relative") {
      const res = resolve(filePath, link.path);
      if (res.ok) pulsar.workspace.open(res.abs);
      else pulsar.notifications.addWarning("Can't open that link", { detail: res.reason, dismissable: true });
    }
  }

  /**
   * Makes a workbook from the template at `filePath` and opens it, which shows it as a workbook
   * (Agent mode). The template is read from disk, so one with unsaved changes in an editor is
   * turned away. Resolves to why it couldn't be made, or null.
   */
  async function createWorkbook(filePath: string, answers: Record<string, string>): Promise<string | null> {
    if (locked(filePath)) return "Save or discard the template's unsaved changes first.";
    const [root] = pulsar.project.relativizePath(filePath);
    const made = makeWorkbook(root || path.dirname(filePath), filePath, answers, new Date());
    if (!made.ok) return made.reason;
    await pulsar.workspace.open(made.path);
    return null;
  }

  /** Opens the template a workbook was made from. Which one is read from the workbook, never the view. */
  function openTemplate(filePath: string): void {
    let origin: ReturnType<typeof format.originOf>;
    try {
      origin = format.originOf(format.parseDoc(fs.readFileSync(filePath, "utf8")));
    } catch {
      return; // the view says the workbook can't be read
    }
    const res = resolve(filePath, origin?.path);
    if (res.ok) pulsar.workspace.open(res.abs);
    else pulsar.notifications.addWarning("Can't open the template", { detail: res.reason, dismissable: true });
  }

  /** The templates in the project's folders, for Workbook: New to list. */
  async function templates(): Promise<TemplateEntry[]> {
    const roots = pulsar.project.getPaths();
    const found = await findTemplates(roots);
    return found.map((file) => {
      const [root, relative] = pulsar.project.relativizePath(file);
      return {
        path: file,
        name: workbookName(path.basename(file)),
        // With several project folders open, the folder's name too, as the fuzzy finder shows it.
        relative: root && roots.length > 1 ? path.join(path.basename(root), relative) : relative,
      };
    });
  }

  return {
    watchWorkbook,
    runStep,
    openPage,
    answerPrompt,
    toggleTask,
    sendMessage,
    openLink,
    createWorkbook,
    openTemplate,
    templates,
  };
}
