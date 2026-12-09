// Workbook: New (workbooks step 5). Lists the project's templates (workbooks whose front matter
// has `template: true`) in a modal panel and opens the one picked; the template's view has the
// New Workbook form at its top, so the form has one place.
//
// The list is a Svelte component in the workbook's built UI (ui/workbook/TemplatePicker.svelte),
// which is loaded only when the command runs: looking for templates and drawing the list cost
// nothing until then, and a failure here can't stop the package activating. This file only
// places it: the panel, where focus goes, and what a pick opens.
const { notify } = require("./notify.js");
const workbooks = require("./workbook-pane.js");

/** @typedef {import("../ui/workbook/types/service.ts").TemplateEntry} TemplateEntry */

async function newWorkbook() {
  /** @type {TemplateEntry[]} */
  let templates;
  try {
    templates = await workbooks.templates();
  } catch (e) {
    notify("addError", "Couldn't look for workbook templates", {
      detail: e instanceof Error ? e.message : String(e),
      dismissable: true,
    });
    return;
  }
  if (!templates.length) {
    notify("addInfo", "No workbook templates in this project", {
      detail: 'A template is a file whose name ends in .workbook.md, with "template: true" in its front matter.',
      dismissable: true,
    });
    return;
  }

  const focused = document.activeElement;
  let open = true;
  // Takes the list down, once: it reports a cancel when it loses focus, which closing it does.
  const close = () => {
    if (!open) return false;
    open = false;
    panel.destroy();
    picker.destroy();
    return true;
  };
  const picker = workbooks.templatePicker({
    templates,
    onPick: (/** @type {TemplateEntry} */ template) => {
      if (close()) atom.workspace.open(template.path);
    },
    onCancel: () => {
      if (close() && focused instanceof HTMLElement) focused.focus();
    },
  });
  const panel = atom.workspace.addModalPanel({ item: picker.element });
  picker.focus();
}

module.exports = { newWorkbook };
