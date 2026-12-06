// What lib/run-tab.js decides: which browser tab a run's `tabs.active()` acts on, captured when the
// run starts. Types only.
import type { Webview } from "./browser-pages.ts";

/** The workspace when a run starts: the item with focus, and the item showing in each visible pane. */
export interface RunStartView {
  focusedItem: unknown;
  shownItems: readonly unknown[];
}

/** The browser bits the picker needs, passed in so it stays free of Pulsar. */
export interface RunTabHelpers {
  webviewOf(item: unknown): Webview | null;
  isWebURL(url: unknown): boolean;
}

/** A pane, as far as a run reads it: the items in it, and whether it has been closed. */
export interface TabPane {
  getItems(): unknown[];
  isDestroyed(): boolean;
}

/**
 * The tab a workbook step runs on: the one showing in the pane to the workbook's right
 * (lib/workbook-tabs.js), and that pane, which the run's other tabs stay in.
 */
export interface WorkbookTab {
  webview: Webview;
  pane: TabPane;
}

/** The run's tab, or why there is none. `pane` is set for a workbook run: see WorkbookTab. */
export type RunTab = { ok: true; webview: Webview; pane?: TabPane } | { ok: false; message: string };

/** What lib/run-tab.js exports, for the TypeScript that loads it (the tests). */
export interface RunTabModule {
  pickRunTab(view: RunStartView, helpers: RunTabHelpers): RunTab;
}
