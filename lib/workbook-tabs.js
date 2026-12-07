// The pane to a workbook's right, where its browser steps work (workbooks step 3c). A step's run
// card opens its page there, offers Run only while the tab showing there is on a page the step
// may act on, and the run acts on that tab. "To the right" is Pulsar's own rule, the one
// `split: "right"` uses: the last pane in the row the workbook's pane sits in
// (Pane::findRightmostSibling), and none when the workbook's pane is that one.
//
// Needs Pulsar, so the workbook service gets it passed in (lib/workbook-pane.js) and its tests
// use a stand-in. The module's shape is WorkbookTabs in ui/workbook/types/service.ts.
const { CompositeDisposable, Disposable } = require("atom");
const { webviewOf } = require("./browser-pages.js");

/** @typedef {import("atom").Pane} Pane */
/** @typedef {import("../types/browser-pages.ts").Webview} Webview */
/** @typedef {import("../ui/workbook/types/service.ts").RightTab} RightTab */

// A new, empty browser tab (tranquil-browser's own address for it).
const BLANK_TAB = "tranquil-browser://blank";
// What a <webview> emits when the page it shows may have changed.
const PAGE_EVENTS = ["dom-ready", "did-navigate", "did-navigate-in-page"];

/**
 * The workbook view of `filePath` and the pane holding it: the view, not a text editor on the file.
 * @param {string} filePath
 * @returns {{ pane: Pane, view: object } | null}
 */
function workbookView(filePath) {
  for (const pane of atom.workspace.getPanes()) {
    for (const item of pane.getItems()) {
      const uri = "getURI" in item && typeof item.getURI === "function" ? item.getURI() : undefined;
      if (uri === filePath && !atom.workspace.isTextEditor(item)) return { pane, view: item };
    }
  }
  return null;
}

/**
 * The pane holding the workbook view of `filePath`.
 * @param {string} filePath
 * @returns {Pane | null}
 */
const workbookPane = (filePath) => workbookView(filePath)?.pane ?? null;

/**
 * The address a browser tab shows, or null while it has none to give.
 * @param {Webview} webview
 * @returns {string | null}
 */
function addressOf(webview) {
  try {
    return webview.isConnected ? webview.getURL() : null;
  } catch {
    return null; // getURL throws until the page is attached and ready
  }
}

/**
 * The browser tab showing to the right of the workbook at `filePath`, or null when none is.
 * @param {string} filePath
 * @returns {RightTab | null}
 */
function rightTab(filePath) {
  const own = workbookPane(filePath);
  const pane = own && own.findRightmostSibling();
  if (!own || !pane || pane === own) return null;
  const webview = webviewOf(pane.getActiveItem());
  const url = webview && addressOf(webview);
  return webview && url !== null ? { url, target: { webview, pane } } : null;
}

/**
 * Shows `url` in a browser tab to the workbook's right, splitting the workbook's pane when
 * nothing is there. A tab already there on the same site is shown instead of a second one; for
 * null (a blank tab), any browser tab there is. Focus stays on the workbook.
 * @param {string} filePath
 * @param {string | null} url
 */
function open(filePath, url) {
  const own = workbookPane(filePath);
  if (!own) return;
  const pane = own.findOrCreateRightmostSibling({ activate: false });
  const origin = url === null ? null : new URL(url).origin;
  /** @param {unknown} item */
  const wanted = (item) => {
    const webview = webviewOf(item);
    const address = webview && addressOf(webview);
    if (!address) return false;
    return origin === null || (URL.canParse(address) && new URL(address).origin === origin);
  };
  const there = wanted(pane.getActiveItem()) ? pane.getActiveItem() : pane.getItems().find(wanted);
  if (there) pane.activateItem(there);
  else atom.workspace.open(url ?? BLANK_TAB, { pane, activatePane: false });
}

/**
 * Brings the workbook's tab to the front of its pane, for a question one of its steps is asking.
 * The pane isn't activated, so keyboard focus stays where it is.
 * @param {string} filePath
 */
function showWorkbook(filePath) {
  const found = workbookView(filePath);
  if (found && found.pane.getActiveItem() !== found.view) found.pane.activateItem(found.view);
}

/**
 * Calls `fn` when what shows to a workbook's right may have changed: a pane added or closed, a
 * different tab in front of a pane, or the page of a tab in front.
 * @param {() => void} fn
 * @returns {Disposable}
 */
function onDidChange(fn) {
  let pages = new CompositeDisposable();
  // Listens to the page of the tab in front of each pane.
  const followPages = () => {
    pages.dispose();
    pages = new CompositeDisposable();
    for (const pane of atom.workspace.getPanes()) {
      const webview = webviewOf(pane.getActiveItem());
      if (!webview) continue;
      for (const event of PAGE_EVENTS) {
        webview.addEventListener(event, fn);
        pages.add(new Disposable(() => webview.removeEventListener(event, fn)));
      }
    }
  };
  // The panes or the tabs in front of them changed: follow the pages now in front.
  const changed = () => {
    followPages();
    fn();
  };
  const subscriptions = new CompositeDisposable();
  subscriptions.add(
    // Calls back for the panes already open, then for each new one.
    atom.workspace.observePanes((/** @type {Pane} */ pane) => subscriptions.add(pane.onDidChangeActiveItem(changed))),
    atom.workspace.onDidAddPane(changed),
    atom.workspace.onDidDestroyPane(changed),
    new Disposable(() => pages.dispose())
  );
  followPages();
  return subscriptions;
}

module.exports = { rightTab, open, onDidChange, showWorkbook };
