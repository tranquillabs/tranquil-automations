// The edits Tranquil makes to a workbook: a step's output, a ticked box, a message. Each takes
// the file's text and returns the new text; the caller writes it (../disk.ts writeDoc). They
// splice the text at positions the parsed tree gives and never write the document back from the
// tree, so nothing but Tranquil's own blocks changes. Inserted text uses the file's own line
// endings.
import { eol, withEol } from "./blocks.ts";
import { parseDoc } from "./doc.ts";

/** `text` with `block` on a line of its own after offset `at`. */
function after(text: string, at: number, block: string): string {
  const nl = eol(text);
  return text.slice(0, at) + nl + nl + withEol(block, nl) + text.slice(at);
}

/** `text` without what is from `start` to `end`, or the blank lines that set it off. */
function cut(text: string, start: number, end: number): string {
  const before = text.slice(0, start).trimEnd();
  return before ? before + text.slice(end) : text.slice(end).trimStart();
}

/**
 * The step's output set to `block`, directly below the step. Every output the step already has
 * is taken out first, wherever it is: one moved or typed elsewhere would otherwise keep the new
 * output away from its step. Returns null when the workbook has no step with that id.
 */
export function setOutput(text: string, id: string, block: string): string | null {
  const outputs = parseDoc(text).blocks.filter((b) => b.kind === "output" && b.id === id);
  // Last first, so cutting one leaves the offsets of those before it as they were.
  const without = outputs.reduceRight((now, b) => cut(now, b.start, b.end), text);
  const run = parseDoc(without).blocks.find((b) => b.kind === "run" && b.id === id);
  return run ? after(without, run.end, block) : null;
}

/**
 * Task `index` ticked or unticked. Returns null when it is no longer as the person saw it
 * (`wasChecked`), because the file changed in between.
 */
export function toggleTask(text: string, index: number, wasChecked: boolean): string | null {
  const task = parseDoc(text).tasks[index];
  if (!task || task.checked !== wasChecked) return null;
  return text.slice(0, task.offset) + (wasChecked ? " " : "x") + text.slice(task.offset + 1);
}

/**
 * A message added at the end, or, with `stepId`, under that step: after its output (or the step
 * itself when it hasn't run) and after the messages and replies already there, so a thread stays
 * in order beside its step.
 */
export function insertMessage(text: string, block: string, stepId?: string): string {
  const { blocks } = parseDoc(text);
  const under = stepId
    ? blocks.find((b) => b.kind === "output" && b.id === stepId) ?? blocks.find((b) => b.kind === "run" && b.id === stepId)
    : undefined;
  if (!under) {
    const nl = eol(text);
    return `${text.trimEnd()}${nl}${nl}${withEol(block, nl)}${nl}`;
  }
  // The thread under it: the messages and replies that follow with nothing but space between.
  let last = under;
  for (const next of blocks.slice(blocks.indexOf(under) + 1)) {
    const inThread = next.kind === "message" || next.kind === "reply";
    if (!inThread || text.slice(last.end, next.start).trim() !== "") break;
    last = next;
  }
  return after(text, last.end, block);
}
