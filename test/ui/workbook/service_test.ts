// The workbook service (ui/workbook/service.ts, ADR-0030) with stand-ins for Pulsar and the run
// manager: what a workbook draws as, running a step and the signed output it writes, "changed
// since this run", messages, ticks, forged blocks, refusing to write over unsaved edits, and a
// browser step's pages: what its card opens, and running only on a page its script may act on;
// and what a step's run asks and tells the person, shown in its card.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";
import type { Webview } from "tranquil-automations/types/browser-pages.ts";
import type { PermissionsModule } from "tranquil-automations/types/permissions.ts";
import type { RunPrompts } from "tranquil-automations/types/run-prompts.ts";
import type { WorkbookTab } from "tranquil-automations/types/run-tab.ts";
import type { RunTextModule } from "tranquil-automations/types/run-text.ts";
import type { TriggersModule } from "tranquil-automations/types/triggers.ts";
import { createWorkbookService } from "tranquil-automations/ui/workbook/service.ts";
import type {
  EditorLike,
  PulsarLike,
  RunManagerLike,
  RunRecord,
  WorkbookModel,
  WorkbookTabs,
} from "tranquil-automations/ui/workbook/types/service.ts";

/** A plain CommonJS module from lib/, evaluated directly, as permissions_test.ts does. */
function libModule<T>(file: string): T {
  const mod = { exports: {} as T };
  new Function(
    "module",
    "exports",
    Deno.readTextFileSync(new URL(import.meta.resolve(`tranquil-automations/lib/${file}`))),
  )(
    mod,
    mod.exports,
  );
  return mod.exports;
}
const perms = libModule<PermissionsModule>("permissions.js");
const text = libModule<RunTextModule>("run-text.js");
const triggers = libModule<TriggersModule>("triggers.js");

const fence = "```";
const WORKBOOK = [
  "# Try",
  "",
  `${fence}run hello`,
  "scripts/hello.ts",
  fence,
  "",
  `${fence}output forged sig=0000`,
  "typed by hand",
  fence,
  "",
  "- [ ] Done",
  "",
].join("\n");

/** A browser tab's webview showing `url`, as far as anything here reads one. */
function webviewOn(url: string): Webview {
  return {
    isConnected: true,
    partition: "",
    getURL: () => url,
    getWebContentsId: () => 1,
    isLoading: () => false,
    executeJavaScript: () => Promise.resolve(undefined),
    capturePage: () => Promise.resolve({ toPNG: () => ({ toString: () => "" }) }),
    reload() {},
    focus() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
  };
}

interface SetupOptions {
  modified?: boolean;
  /** Keeps the run going until `finish()`. */
  hold?: boolean;
  /** The run manager turns the run away, as it does on declined consent. */
  refuse?: boolean;
  /** The run manager throws this, as it does when it can't set a run up. */
  fail?: string;
  /** The script's permission header, after `// @permissions `. */
  permissions?: string;
  /** The step's run block info string, after `run hello`. */
  runInfo?: string;
}

/** A workbook, its script and a service with stand-ins. `showRight(url)` puts a browser tab on `url` to the workbook's right (null: none). */
function setup(options: SetupOptions = {}) {
  const dir = Deno.makeTempDirSync({ prefix: "workbook-service-" });
  Deno.mkdirSync(`${dir}/scripts`);
  Deno.writeTextFileSync(`${dir}/scripts/hello.ts`, `// @permissions ${options.permissions ?? "none"}\nconsole.log('hi');\n`);
  const doc = `${dir}/try.workbook.md`;
  Deno.writeTextFileSync(doc, WORKBOOK.replace("run hello", `run hello${options.runInfo ? ` ${options.runInfo}` : ""}`));
  const notices: string[] = [];
  const editor: EditorLike = {
    getPath: () => doc,
    isModified: () => Boolean(options.modified),
    onDidChangeModified: () => ({ dispose() {} }),
  };
  const pulsar: PulsarLike = {
    getConfigDirPath: () => dir,
    project: { relativizePath: (p) => [dir, p.slice(dir.length + 1)] },
    workspace: {
      getTextEditors: () => [editor],
      observeTextEditors: (fn) => {
        fn(editor);
        return { dispose() {} };
      },
      open: () => Promise.resolve(undefined),
    },
    notifications: {
      addWarning: (m) => notices.push(`warning: ${m}`),
      addError: (m) => notices.push(`error: ${m}`),
    },
  };
  const runs: string[] = [];
  const runTabs: (WorkbookTab | undefined)[] = [];
  /** How each run was told to ask and tell the person. */
  const runPrompts: RunPrompts[] = [];
  /** The workbooks brought to the front of their pane. */
  const shows: string[] = [];
  const right: { tab: WorkbookTab | null } = { tab: null };
  const opened: (string | null)[] = [];
  const tabs: WorkbookTabs = {
    rightTab: () => (right.tab ? { url: right.tab.webview.getURL(), target: right.tab } : null),
    open: (_filePath, url) => void opened.push(url),
    onDidChange: () => ({ dispose() {} }),
  };
  const showRight = (url: string | null) => {
    right.tab = url === null ? null : { webview: webviewOn(url), pane: { getItems: () => [], isDestroyed: () => false } };
  };
  const onStart = new Set<(record: RunRecord) => void>();
  const gate = Promise.withResolvers<void>();
  if (!options.hold) gate.resolve();
  const runManager: RunManagerLike = {
    run: ({ scriptPath, trigger, tab, prompts }) => {
      runs.push(`${scriptPath} ${trigger}`);
      runTabs.push(tab);
      if (prompts) runPrompts.push(prompts);
      if (options.fail) return Promise.reject(new Error(options.fail));
      if (options.refuse) {
        const refusal: RunRecord = { runId: "r", scriptPath, trigger, state: "cancelled", startedAt: 1_000 };
        for (const fn of onStart) fn({ ...refusal, output: "Permissions not approved\n" });
        return Promise.resolve(null);
      }
      return Promise.resolve("run-1");
    },
    whenDone: async (): Promise<RunRecord> => {
      await gate.promise;
      return {
        runId: "run-1",
        scriptPath: `${dir}/scripts/hello.ts`,
        trigger: `workbook:${doc}`,
        state: "succeeded",
        startedAt: 1_000,
        endedAt: 2_500,
        output: "hi\n",
        result: [{ customer: "Acme", total: 12 }],
      };
    },
    onDidStartRun: (fn) => {
      onStart.add(fn);
      return { dispose: () => void onStart.delete(fn) };
    },
  };
  const service = createWorkbookService({
    pulsar,
    runManager: () => runManager,
    runText: text.runText,
    stateLabels: text.STATE_LABELS,
    formatDuration: text.formatDuration,
    parseHeader: perms.parseHeader,
    renderGrants: perms.renderGrants,
    workbookTrigger: triggers.workbookTrigger,
    tabs,
    showWorkbook: (filePath) => void shows.push(filePath),
  });
  return { dir, doc, service, notices, runs, runTabs, runPrompts, shows, right, opened, showRight, finish: gate.resolve };
}

/** The model the service draws for the workbook right now. */
async function drawn(service: ReturnType<typeof setup>["service"], doc: string) {
  const got: { model?: WorkbookModel } = {};
  const stop = service.watchWorkbook(doc, (m) => (got.model = m));
  await new Promise((r) => setTimeout(r, 0));
  stop();
  const m = got.model;
  assert(m, "the first draw arrives at once");
  if (m.error !== undefined) throw new Error(m.error);
  return m;
}

/** The step's run card as the service draws it now. */
async function stepCard(service: ReturnType<typeof setup>["service"], doc: string) {
  const run = (await drawn(service, doc)).blocks[0];
  assert(run.kind === "run");
  return run;
}

/** The step's state as the service draws it now. */
async function stepState(service: ReturnType<typeof setup>["service"], doc: string) {
  return (await stepCard(service, doc)).state;
}

Deno.test("a workbook draws as Markdown with placeholders, and a model per block", async () => {
  const { service, doc } = setup();
  const model = await drawn(service, doc);
  assertEquals(model.title, "Try");
  assertEquals(model.blocks.map((b) => b.kind), ["run", "unverified"]);
  assertStringIncludes(model.markdown, `WB${model.nonce}N0`);
  assertEquals(model.tasks, [false]);
  const run = model.blocks[0];
  assert(run.kind === "run");
  assert(run.state.kind === "new", "it hasn't run yet");
  assertEquals(run.state.script.grants.summary, "no permissions");
  assertEquals(run.state.script.pages, undefined, "no browser grant, so nothing to open or wait for");
});

Deno.test("Run writes a signed output under the step, and a changed script shows as changed", async () => {
  const { service, doc, dir, runs, runTabs } = setup();
  await service.runStep(doc, "hello");
  assertEquals(runs, [`${dir}/scripts/hello.ts workbook:${doc}`]);
  assertEquals(runTabs, [undefined], "no browser grant: it runs with nothing to its right, and is given no tab");
  const after = await drawn(service, doc);
  assertEquals(after.blocks.map((b) => b.kind), ["run", "output", "unverified"]);
  const output = after.blocks[1];
  assert(output.kind === "output");
  assertEquals([output.script, output.state, output.tone, output.duration], [
    "hello.ts",
    "ok",
    "success",
    "2s",
  ]);
  assertEquals(output.text, "hi");
  assertEquals(output.result, [{ customer: "Acme", total: 12 }]);
  assertEquals((await stepState(service, doc)).kind, "current");

  Deno.writeTextFileSync(`${dir}/scripts/hello.ts`, "// @permissions none\nconsole.log('changed');\n");
  assertEquals((await stepState(service, doc)).kind, "changed");

  // Edited by hand, the output no longer passes as Tranquil's.
  Deno.writeTextFileSync(doc, Deno.readTextFileSync(doc).replace("\nhi\n", "\nhello\n"));
  assertEquals((await drawn(service, doc)).blocks[1].kind, "unverified");
});

Deno.test("a message is signed and lands under its step; a tick changes the file", async () => {
  const { service, doc } = setup();
  assertEquals(service.sendMessage(doc, "why?", "hello"), true);
  assertEquals(service.sendMessage(doc, "   "), false, "nothing to send");
  service.toggleTask(doc, 0, false);
  const model = await drawn(service, doc);
  assertEquals(model.blocks.map((b) => b.kind), ["run", "message", "unverified"]);
  const message = model.blocks[1];
  assert(message.kind === "message");
  assertEquals([message.body, message.startOpen], ["why?", true]);
  assertEquals(model.tasks, [true]);
  assertStringIncludes(Deno.readTextFileSync(doc), "- [x] Done");
});

Deno.test("nothing is written while an editor holds unsaved changes to the workbook", async () => {
  const { service, doc, notices, runs } = setup({ modified: true });
  const before = Deno.readTextFileSync(doc);
  assertEquals(service.sendMessage(doc, "hello"), false);
  service.toggleTask(doc, 0, false);
  await service.runStep(doc, "hello");
  assertEquals(Deno.readTextFileSync(doc), before);
  assertEquals(runs, [], "no run starts either");
  assert(notices.every((n) => n.startsWith("warning: Save or discard")));
  assertEquals((await drawn(service, doc)).locked, true, "the run card offers no Run while locked");
});

Deno.test("a step mid-run shows its phase, and clicks on Run do nothing until it's back to idle", async () => {
  const { service, doc, runs, finish } = setup({ hold: true });
  const first = service.runStep(doc, "hello");
  await service.runStep(doc, "hello"); // the run manager is still starting the first
  await new Promise((r) => setTimeout(r, 0));
  const mid = await stepState(service, doc);
  assert(mid.kind === "running");
  assertEquals(mid.phase, "running");
  await service.runStep(doc, "hello"); // the script is running
  assertEquals(runs.length, 1, "one run, however many clicks");

  finish();
  await first;
  assertEquals((await stepState(service, doc)).kind, "current");
  await service.runStep(doc, "hello");
  assertEquals(runs.length, 2, "idle again, so Run runs");
});

for (
  const [name, options, text] of [
    ["refused", { refuse: true }, "Permissions not approved"],
    ["that can't be set up", { fail: "no free port" }, "no free port"],
  ] as const
) {
  Deno.test(`a run ${name} writes a "not started" output, and the step can run again`, async () => {
    const { service, doc, runs } = setup(options);
    await service.runStep(doc, "hello");
    const model = await drawn(service, doc);
    const output = model.blocks[1];
    assert(output.kind === "output", "signed, and it verifies (a refusal's text ends in a newline)");
    assertEquals([output.state, output.tone, output.text], ["not started", "warning", text]);
    assertEquals((await stepState(service, doc)).kind, "current");
    await service.runStep(doc, "hello");
    assertEquals(runs.length, 2);
  });
}

/** The step's pages as the service draws them now. */
async function stepPages(service: ReturnType<typeof setup>["service"], doc: string) {
  const state = await stepState(service, doc);
  assert(state.kind !== "refused" && state.kind !== "running");
  assert(state.script.pages, "a browser step has pages");
  return state.script.pages;
}

// The browser's start page, as a blank tab shows it.
const START_PAGE = "file:///Applications/Tranquil.app/tranquil-browser/resources/home.html?theme=dark";

Deno.test("a browser step's card opens a page per site, and Run waits for one of them to the workbook's right", async () => {
  const { service, doc, runs, runTabs, right, opened, showRight } = setup({
    permissions: "tabs sites=example.com,*.shop.example",
  });
  const pages = await stepPages(service, doc);
  assertEquals(pages.open, [
    { label: "Open example.com", url: "https://example.com/" },
    { label: "Open shop.example", url: "https://shop.example/" },
  ]);
  assertEquals(pages.blocked, "This step uses the browser. Open its page with the button above.");
  await service.runStep(doc, "hello");

  for (const url of [START_PAGE, "https://other.test/", "https://example.com.evil.test/"]) {
    showRight(url);
    assertEquals(
      (await stepPages(service, doc)).blocked,
      "This step works on example.com, *.shop.example. Open it with the button above.",
      url,
    );
    await service.runStep(doc, "hello");
  }
  assertEquals(runs, [], "no run starts while the page to the right isn't one the step may act on");

  showRight("https://www.shop.example/basket");
  assertEquals((await stepPages(service, doc)).blocked, null);
  await service.runStep(doc, "hello");
  assertEquals(runs.length, 1);
  assert(right.tab);
  assertEquals(runTabs, [right.tab], "the run is given the tab to the right");

  service.openPage(doc, "hello", 1);
  service.openPage(doc, "hello", 7); // no such button
  service.openPage(doc, "nope", 0); // no such step
  assertEquals(opened, ["https://shop.example/"]);
});

Deno.test("with sites=*, the card opens a blank browser tab, and the step runs on any web page", async () => {
  const { service, doc, runs, opened, showRight } = setup({ permissions: "forms sites=*" });
  assertEquals((await stepPages(service, doc)).open, [{ label: "Open browser", url: null }]);
  showRight(START_PAGE);
  assertEquals((await stepPages(service, doc)).blocked, "This step works on any web page. Go to one in the tab to the right.");
  service.openPage(doc, "hello", 0);
  assertEquals(opened, [null]);
  showRight("http://localhost:3000/orders.html");
  assertEquals((await stepPages(service, doc)).blocked, null);
  await service.runStep(doc, "hello");
  assertEquals(runs.length, 1);
});

Deno.test("page= on the run block names the page the card opens, on one of the script's sites", async () => {
  const page = "http://localhost:3000/new-customer.html";
  const named = setup({ permissions: "tabs sites=localhost", runInfo: `page=${page}` });
  assertEquals((await stepPages(named.service, named.doc)).open, [
    { label: "Open localhost:3000/new-customer.html", url: page },
  ]);
  named.showRight(page);
  assertEquals((await stepPages(named.service, named.doc)).blocked, null);

  for (
    const [runInfo, why] of [
      ["page=https://evil.test/", "This step's page is on evil.test, and its script may act only on localhost."],
      ["page=file:///etc/hosts", "This step's page= isn't a web address (http or https): file:///etc/hosts"],
    ]
  ) {
    const off = setup({ permissions: "tabs sites=localhost", runInfo });
    off.showRight("http://localhost:3000/");
    assertEquals(await stepPages(off.service, off.doc), { open: [], blocked: why });
    await off.service.runStep(off.doc, "hello");
    off.service.openPage(off.doc, "hello", 0);
    assertEquals([off.runs, off.opened], [[], []], "it opens nothing and can't run");
  }
});

const QUESTION = { title: "hello.ts asks:", detail: "Send <b>it</b>?", yes: "Allow", no: "Deny" };

Deno.test("what a step's run asks and tells shows in its card while it runs, not as toasts", async () => {
  const { service, doc, notices, runPrompts, shows, finish } = setup({ hold: true });
  const stop = service.watchWorkbook(doc, () => {}); // the workbook is open in a view
  const run = service.runStep(doc, "hello");
  await new Promise((r) => setTimeout(r, 0));
  const [prompts] = runPrompts;
  assert(prompts, "the run is given the card's prompts");

  const first = prompts.ask(QUESTION);
  prompts.notify("success", "Saved **3** rows");
  let card = await stepCard(service, doc);
  assertEquals(card.prompts, [{ number: 1, ...QUESTION }], "as text: the card draws it as written");
  assertEquals(card.notices, [{ level: "success", message: "Saved **3** rows" }]);
  assertEquals(shows, [doc], "the workbook is brought to the front for the question");

  service.answerPrompt(doc, "hello", 99, true);
  assertEquals((await stepCard(service, doc)).prompts.length, 1, "an answer to another question does nothing");
  service.answerPrompt(doc, "hello", 1, true);
  assertEquals(await first.answer, true);
  service.answerPrompt(doc, "hello", 1, false);
  assertEquals(await first.answer, true, "the first answer stands");
  assertEquals((await stepCard(service, doc)).prompts, []);

  // Two at once both show; closing one (out of time) answers it no and leaves the other.
  const second = prompts.ask(QUESTION);
  const third = prompts.ask({ ...QUESTION, detail: "And this?" });
  assertEquals((await stepCard(service, doc)).prompts.map((p) => p.number), [2, 3]);
  second.close();
  assertEquals(await second.answer, false);
  assertEquals((await stepCard(service, doc)).prompts.map((p) => [p.number, p.detail]), [[3, "And this?"]]);

  // A run that was refused or failed says so in its output, so the card's prompts raise nothing.
  prompts.refused("hello.ts declares no permissions", "Add a header.", "run-1");
  prompts.failed("Automation failed: hello.ts", "boom", "run-1");
  assertEquals(notices, []);

  finish();
  await run;
  assertEquals(await third.answer, false, "the run is over, so what it was still asking is answered no");
  card = await stepCard(service, doc);
  assertEquals([card.prompts, card.notices], [[], []], "the card is clear again; the output holds what the run told");
  assertEquals(await prompts.ask(QUESTION).answer, false, "a question after the run is answered no");
  stop();
});

Deno.test("a question nobody can see a card for is answered no", async () => {
  const { service, doc, runPrompts, shows, finish } = setup({ hold: true });
  const run = service.runStep(doc, "hello");
  await new Promise((r) => setTimeout(r, 0));
  const [prompts] = runPrompts;
  assertEquals(await prompts.ask(QUESTION).answer, false, "no view is open on the workbook");
  assertEquals(shows, []);

  const stop = service.watchWorkbook(doc, () => {});
  const asked = prompts.ask(QUESTION);
  stop(); // the last view closes
  assertEquals(await asked.answer, false);
  finish();
  await run;
});

Deno.test("the card keeps a run's newest notices", async () => {
  const { service, doc, runPrompts, finish } = setup({ hold: true });
  const stop = service.watchWorkbook(doc, () => {});
  const run = service.runStep(doc, "hello");
  await new Promise((r) => setTimeout(r, 0));
  for (let n = 1; n <= 25; n++) runPrompts[0].notify("info", `Row ${n}`);
  const { notices } = await stepCard(service, doc);
  assertEquals([notices.length, notices[0].message, notices[19].message], [20, "Row 6", "Row 25"]);
  finish();
  await run;
  stop();
});
