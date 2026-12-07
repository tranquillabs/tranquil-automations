// How a run asks the person a question and tells them things, as toasts: the default for every
// run (types/run-prompts.ts has the interface). A workbook step passes its own, which shows the
// same things in the step's card (ui/workbook/service.ts). Whether to ask, what to ask and what a
// missing answer means stay with the callers: lib/consent.js, and UiCap in
// lib/runner-capabilities.js.
const { escapeMarkdown, notify } = require("./notify.js");

/** @typedef {import("../types/run-prompts.ts").NoticeLevel} NoticeLevel */
/** @typedef {import("../types/run-prompts.ts").Question} Question */
/** @typedef {import("../types/run-prompts.ts").Asked} Asked */
/** @typedef {import("../types/run-prompts.ts").RunPrompts} RunPrompts */

/** @type {Readonly<Record<NoticeLevel, "addInfo" | "addSuccess" | "addWarning" | "addError">>} */
const NOTIFY_KINDS = { info: "addInfo", success: "addSuccess", warning: "addWarning", error: "addError" };

/**
 * @param {unknown} level as a script sent it
 * @returns {level is NoticeLevel}
 */
const isNoticeLevel = (level) => typeof level === "string" && Object.hasOwn(NOTIFY_KINDS, level);

/**
 * A question as a toast with two buttons, which stays until it is answered. Dismissing it
 * answers no.
 * @param {Question} question
 * @returns {Asked}
 */
function ask({ title, detail, yes, no }) {
  /** @type {(answer: boolean) => void} */
  let resolve = () => {};
  /** @type {Promise<boolean>} */
  const answer = new Promise((r) => (resolve = r));
  let settled = false;
  /** @param {boolean} value */
  const settle = (value) => {
    if (settled) return;
    settled = true;
    resolve(value);
    notification.dismiss();
  };
  // A notification's title renders as Markdown with HTML on; its detail is plain text.
  const notification = atom.notifications.addWarning(escapeMarkdown(title), {
    detail,
    dismissable: true,
    buttons: [
      { text: yes, onDidClick: () => settle(true) },
      { text: no, onDidClick: () => settle(false) },
    ],
  });
  notification.onDidDismiss(() => settle(false));
  return { answer, close: () => settle(false) };
}

/**
 * @param {() => ((runId: string) => void) | undefined} showRuns the handler behind Show Runs, if any
 * @returns {RunPrompts}
 */
function toastPrompts(showRuns) {
  /**
   * An error toast that leads to the run in the Runs panel.
   * @param {string} title
   * @param {string} detail
   * @param {string} runId
   * @param {number} timeout how long it stays, in ms; 0 for until dismissed
   */
  const runError = (title, detail, runId, timeout) => {
    const show = showRuns();
    notify("addError", escapeMarkdown(title), {
      detail,
      timeout,
      buttons: show ? [{ text: "Show Runs", onDidClick: () => show(runId) }] : undefined,
    });
  };
  return {
    ask,
    notify: (level, message) => void notify(NOTIFY_KINDS[level], escapeMarkdown(message)),
    // No auto-hide: this has to stay long enough to read and act on.
    refused: (title, detail, runId) => runError(title, detail, runId, 0),
    // Ten seconds leaves time to reach the Show Runs button.
    failed: (title, detail, runId) => runError(title, detail, runId, 10000),
  };
}

module.exports = { toastPrompts, isNoticeLevel };
