// What makes a file a workbook, and the folder it owns: the one statement of both. A workbook is
// a file whose name ends in `.workbook.md`, and `x.workbook.md` owns the data folder `x/` beside
// it. The SDK gives a script that folder (context.ts), and the workbook view finds, names and
// makes workbooks by the same rule (ui/workbook/). It uses nothing of Deno's or Node's, so both
// can load it. The plain JavaScript that can't import it keeps copies held to it by tests:
// lib/workbook-pane.js by test/ui/workbook/format_test.ts, lib/triggers.js by
// test/lib/triggers_test.ts, and tranquil-theme-icons by tranquil-test-suite's workbook-tabs
// smoke suite.

export const WORKBOOK_SUFFIX = ".workbook.md";

/** A workbook's path or file name without the ending: its data folder, or that folder's name. */
export const workbookName = (file: string): string =>
  file.endsWith(WORKBOOK_SUFFIX) ? file.slice(0, -WORKBOOK_SUFFIX.length) : file;
