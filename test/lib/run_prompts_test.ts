// How a run asks and tells the person as toasts (lib/run-prompts.js), the default for every run
// but a workbook step's. The module is CommonJS and needs require, so it is loaded through
// createRequire; `atom` is a stand-in that keeps the notifications it is asked to show.
import { assert, assertEquals } from "jsr:@std/assert@^1";
import { createRequire } from "node:module";
import type { RunPromptsModule } from "tranquil-automations/types/run-prompts.ts";

interface ToastButton {
  text: string;
  onDidClick(): void;
}
interface Toast {
  kind: string;
  message: string;
  detail?: string;
  buttons: ToastButton[];
  dismissed: boolean;
  dismiss(): void;
  onDidDismiss(fn: () => void): void;
}

const toasts: Toast[] = [];
function show(kind: string) {
  return (message: string, options: { detail?: string; buttons?: ToastButton[] } = {}): Toast => {
    const dismissals: (() => void)[] = [];
    const toast: Toast = {
      kind,
      message,
      detail: options.detail,
      buttons: options.buttons ?? [],
      dismissed: false,
      dismiss() {
        if (toast.dismissed) return;
        toast.dismissed = true;
        for (const fn of dismissals) fn();
      },
      onDidDismiss: (fn) => void dismissals.push(fn),
    };
    toasts.push(toast);
    return toast;
  };
}
// The parts of Pulsar's `atom` the module touches. A toast hides itself after 1 ms here.
Object.assign(globalThis, {
  atom: {
    config: { get: () => 1 },
    notifications: {
      addInfo: show("info"),
      addSuccess: show("success"),
      addWarning: show("warning"),
      addError: show("error"),
    },
  },
});

const require = createRequire(import.meta.url);
const { toastPrompts, isNoticeLevel }: RunPromptsModule = require(
  new URL(import.meta.resolve("tranquil-automations/lib/run-prompts.js")).pathname,
);

const QUESTION = { title: "notes_*.ts asks:", detail: "Send <b>it</b>?", yes: "Allow", no: "Deny" };
const shown: string[] = [];
const prompts = toastPrompts(() => (runId) => void shown.push(runId));
const last = () => toasts[toasts.length - 1];
const click = (toast: Toast, text: string) => toast.buttons.find((b) => b.text === text)?.onDidClick();

Deno.test("a question is a warning toast with its two buttons, its title escaped", () => {
  prompts.ask(QUESTION).close();
  const toast = last();
  assertEquals(toast.kind, "warning");
  assertEquals(toast.message, "notes\\_\\*\\.ts asks\\:", "the title renders as Markdown, so it is escaped");
  assertEquals(toast.detail, "Send <b>it</b>?", "the detail is plain text already");
  assertEquals(toast.buttons.map((b) => b.text), ["Allow", "Deny"]);
});

Deno.test("yes answers true, no answers false, and either takes the toast down", async () => {
  const yes = prompts.ask(QUESTION);
  click(last(), "Allow");
  assertEquals(await yes.answer, true);
  assert(last().dismissed);

  const no = prompts.ask(QUESTION);
  click(last(), "Deny");
  assertEquals(await no.answer, false);
  assert(last().dismissed);
});

Deno.test("dismissing a question, or closing it, answers no; the first answer stands", async () => {
  const dismissed = prompts.ask(QUESTION);
  last().dismiss();
  assertEquals(await dismissed.answer, false);

  const closed = prompts.ask(QUESTION);
  closed.close();
  assert(last().dismissed, "close() takes the toast down");
  assertEquals(await closed.answer, false);

  const answered = prompts.ask(QUESTION);
  click(last(), "Allow");
  answered.close();
  click(last(), "Deny");
  assertEquals(await answered.answer, true);
});

Deno.test("a notice is a toast of its level, shown as written", async () => {
  prompts.notify("success", "Saved **3** rows");
  assertEquals([last().kind, last().message], ["success", "Saved \\*\\*3\\*\\* rows"]);
  prompts.notify("error", "<img src=x>");
  assertEquals([last().kind, last().message], ["error", "\\<img src\\=x\\>"]);
  await new Promise((r) => setTimeout(r, 20)); // both hide themselves
  assert(last().dismissed);
});

Deno.test("a run that was refused stays until dismissed, and leads to the run in the Runs panel", () => {
  prompts.refused("notes_1.ts declares no permissions", "Add a header.", "run-7");
  const toast = last();
  assertEquals([toast.kind, toast.message, toast.detail], ["error", "notes\\_1\\.ts declares no permissions", "Add a header."]);
  click(toast, "Show Runs");
  assertEquals(shown, ["run-7"]);
  assert(!toast.dismissed);
  toast.dismiss();

  // With nothing behind Show Runs, there is no button.
  toastPrompts(() => undefined).refused("Deno not found", "Install it.", "run-8");
  assertEquals(last().buttons, []);
  last().dismiss();
});

Deno.test("only the SDK's four levels are notice levels", () => {
  for (const level of ["info", "success", "warning", "error"]) assert(isNoticeLevel(level), level);
  for (const level of ["", "fatal", "toString", undefined, 1]) assert(!isNoticeLevel(level), String(level));
});
