// The workbook's UI and service, built into dist/workbook-ui.js and loaded by lib/workbook-pane.js.
import { flushSync } from "svelte";
import { mountInShadow, SveltePane } from "../common/index.js";
import TemplatePicker from "./TemplatePicker.svelte";
import Workbook from "./Workbook.svelte";

export { createWorkbookService } from "./service.ts";

/** @typedef {import("./types/pane.ts").SavedWorkbook} SavedWorkbook */
/** @typedef {import("./types/pane.ts").WorkbookPaneOptions} WorkbookPaneOptions */
/** @typedef {import("./types/pane.ts").TemplatePickerOptions} TemplatePickerOptions */
/** @typedef {import("./types/pane.ts").TemplatePickerPanel} TemplatePickerPanel */

/**
 * The pane a `*.workbook.md` opens in. `saved` is what the pane last saved (its file and scroll);
 * `service` is the workbook service (service.ts); `composer` is the message box the loader made (a
 * Pulsar text editor, slotted in); `css` is the built stylesheet; `deserializer` is the name
 * Pulsar restores the pane by; `themeMode` says whether the app's theme is light or dark, and
 * `onThemeChange` when to ask again.
 * @param {SavedWorkbook} saved
 * @param {WorkbookPaneOptions} options
 * @returns {SveltePane<Record<string, unknown>>}
 */
export function workbookPane(saved, { service, composer, css, deserializer, themeMode, onThemeChange }) {
  const { filePath, scrollTop = 0 } = saved;
  return new SveltePane({
    component: Workbook,
    props: { filePath, scrollTop, service, composer },
    css,
    themeMode,
    onThemeChange,
    className: "tranquil-workbook",
    uri: filePath,
    title: filePath.split(/[\\/]/).pop() ?? filePath,
    // The checklist a workbook's file has in the tree view (tranquil-theme-icons draws both).
    iconName: "workbook",
    allowedLocations: ["center", "right"],
    serialize: (state) => ({ deserializer, filePath, ...state }),
    slots: { composer: composer.element },
    onDestroy: composer.destroy,
  });
}

/**
 * Workbook: New's list of templates, as an element for a modal panel. `templates` is what the
 * service found; `onPick(template)` and `onCancel()` say how it ended; `css` and `themeMode` are
 * as for the pane. The caller shows `element`, calls `focus()`, and `destroy()` when it is done.
 * @param {TemplatePickerOptions} options
 * @returns {TemplatePickerPanel}
 */
export function templatePicker({ templates, onPick, onCancel, css, themeMode }) {
  const element = document.createElement("div");
  element.className = "tranquil-new-workbook";
  const ui = mountInShadow(element, TemplatePicker, { templates, onPick, onCancel }, css);
  // Drawn now, not on the next tick: the caller focuses its field as soon as it is in the panel.
  flushSync();
  ui.setMode(themeMode());
  return { element, focus: () => ui.component.focus(), destroy: () => ui.destroy() };
}
