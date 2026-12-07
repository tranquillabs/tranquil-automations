// How a run asks the person a question and tells them things (lib/run-prompts.js): the permissions
// prompt, a script's ui.confirm and ui.notify, and a run that didn't start or failed. One run has
// one RunPrompts, so where all of it shows is decided once: toasts, or, for a workbook step, the
// step's card (ui/workbook/service.ts). The SDK's notice levels are the source for NoticeLevel.
// Types only.
import type { NoticeLevel } from "../deno/types/ui.ts";

export type { NoticeLevel };

/** A yes-or-no question, as plain text. Whatever shows it makes the text safe for where it shows. */
export interface Question {
  title: string;
  detail: string;
  /** The two buttons' labels. */
  yes: string;
  no: string;
}

/** A question being shown. */
export interface Asked {
  /** The person's answer. No, too, when the question was taken down unanswered. */
  answer: Promise<boolean>;
  /** Takes the question down, which answers no. Does nothing once it has an answer. */
  close(): void;
}

export interface RunPrompts {
  ask(question: Question): Asked;
  /** A script's ui.notify. */
  notify(level: NoticeLevel, message: string): void;
  /** The run was turned away before it started: no Deno, a bad header. */
  refused(title: string, detail: string, runId: string): void;
  /** The run started and failed. */
  failed(title: string, detail: string, runId: string): void;
}

/** What lib/run-prompts.js exports, for the TypeScript that loads it (the tests). */
export interface RunPromptsModule {
  /** The default: toasts. `showRuns` gives the handler behind their Show Runs button, if any. */
  toastPrompts(showRuns: () => ((runId: string) => void) | undefined): RunPrompts;
  isNoticeLevel(level: unknown): level is NoticeLevel;
}
