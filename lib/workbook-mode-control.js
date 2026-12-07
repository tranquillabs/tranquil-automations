// A workbook tab's two modes, as Markdown has source and preview (workbooks step 3c): Agent, the
// rendered workbook, and Edit, its Markdown in a text editor. One pane control swaps the tab
// between them in place: same pane, same position. Each side is a complete tab of its own, so
// either survives a window reload as what it is. A workbook opens in Agent mode.
//
// The swap is tranquil-config's for Markdown preview (src/index.js), without its bookkeeping:
// the side being left is closed, not kept, since the other side is rebuilt from the file.
const { CompositeDisposable } = require("atom");
const paneControls = require("./pane-controls.js");
const { WORKBOOK_SUFFIX, isWorkbookPath, openWorkbookPane } = require("./workbook-pane.js");

// A workbook's file in the tree view. Its name also ends in ".md", so the core markdown-preview
// package offers its "Markdown Preview" item there, which would draw the workbook as ordinary
// Markdown in Pulsar's own renderer. A workbook's rendered side is the workbook view, which
// opening the file gives, so the item is taken off: Pulsar merges context-menu items with the
// same label for an element and keeps the one whose selector is more specific
// (src/context-menu-manager.js templateForEvent, src/menu-helpers.js merge), whichever was
// added first. This selector repeats markdown-preview's own ".md" test to be the more specific.
const WORKBOOK_IN_TREE = `.tree-view .file .name[data-name$="${WORKBOOK_SUFFIX}"][data-name$=".md"]`;
const HIDDEN_MARKDOWN_PREVIEW = { label: "Markdown Preview", command: "markdown-preview:preview-file", visible: false };

/** @typedef {import("atom").Pane} Pane */
/** @typedef {import("atom").TextEditor} TextEditor */

/**
 * A text editor on a workbook file: Edit mode.
 * @param {unknown} item
 * @returns {item is TextEditor}
 */
const isWorkbookEditor = (item) => atom.workspace.isTextEditor(item) && isWorkbookPath(item.getPath());

/**
 * The workbook view: Agent mode.
 * @param {unknown} item
 * @returns {item is { getURI(): string }}
 */
const isWorkbookView = (item) =>
  typeof item === "object" && item !== null && !atom.workspace.isTextEditor(item) &&
  "getURI" in item && typeof item.getURI === "function" && isWorkbookPath(item.getURI());

/**
 * Puts `next` in front where `item` is in `pane`, then closes `item`. Closing an editor with
 * unsaved changes asks first; on Cancel, `next` is closed and `item` stays in front.
 * @param {Pane} pane
 * @param {object} item
 * @param {object} next
 */
async function swap(pane, item, next) {
  pane.addItem(next, { index: pane.getItems().indexOf(item) });
  pane.activateItem(next);
  if (!(await pane.destroyItem(item))) {
    pane.activateItem(item);
    await pane.destroyItem(next, true);
  }
  atom.views.getView(pane).focus();
}

/**
 * Agent to Edit. The editor is built on the file's buffer, not opened by path, which would only
 * bring back the workbook view (lib/tranquil-automations.js's opener).
 * @param {Pane} pane
 * @param {{ getURI(): string }} view
 */
async function showEditor(pane, view) {
  const buffer = await atom.project.bufferForPath(view.getURI());
  // autoHeight: false, as for any editor that fills a pane (rules/pulsar.md).
  await swap(pane, view, atom.workspace.buildTextEditor({ buffer, autoHeight: false }));
}

/**
 * Edit to Agent.
 * @param {Pane} pane
 * @param {TextEditor} editor
 */
async function showWorkbook(pane, editor) {
  const filePath = editor.getPath();
  if (filePath) await swap(pane, editor, openWorkbookPane({ filePath }));
}

function activate() {
  return new CompositeDisposable(
    atom.contextMenu.add({ [WORKBOOK_IN_TREE]: [HIDDEN_MARKDOWN_PREVIEW] }),
    paneControls.register(isWorkbookView, [
      {
        id: "workbook-edit",
        icon: "edit",
        title: "Edit Workbook",
        action: (/** @type {{ pane: Pane, item: unknown }} */ { pane, item }) => isWorkbookView(item) && showEditor(pane, item),
      },
    ]),
    paneControls.register(isWorkbookEditor, [
      {
        id: "workbook-show",
        icon: "open-preview",
        title: "Show Workbook",
        action: (/** @type {{ pane: Pane, item: unknown }} */ { pane, item }) => isWorkbookEditor(item) && showWorkbook(pane, item),
      },
    ])
  );
}

module.exports = { activate, isWorkbookEditor };
