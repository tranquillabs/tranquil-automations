// A workbook's own fenced blocks as text: their kinds, the words of a fence's info line, and
// the text Tranquil writes for one. Pure: no disk, no DOM.
import { toMarkdown } from "mdast-util-to-markdown";
import type { BlockAttrs, BlockKind } from "../types/format.ts";

export const BLOCK_KINDS: readonly BlockKind[] = ["run", "file", "output", "message", "reply"];
export const isBlockKind = (word: string): word is BlockKind => BLOCK_KINDS.some((kind) => kind === word);

/** A step's id: kebab-case. */
export const STEP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The words after a fence's kind: `read-form sig=abc` is the id `read-form` and the attribute
 * `sig`. The id is the first word that isn't `key=value`.
 */
export function infoWords(meta: string | null | undefined): { id: string | undefined; attrs: Record<string, string> } {
  const words = (meta ?? "").split(/\s+/).filter(Boolean);
  const pairs = words.filter((word) => word.indexOf("=") > 0).map((word) => {
    const at = word.indexOf("=");
    return [word.slice(0, at), word.slice(at + 1)];
  });
  return { id: words.find((word) => word.indexOf("=") <= 0), attrs: Object.fromEntries(pairs) };
}

/** Whether `line` closes a fence opened with `marker`: only the marker's character, at least as many. */
export function closesFence(line: string, marker: string): boolean {
  const run = line.trimEnd();
  return run.length >= marker.length && run === marker[0].repeat(run.length);
}

/** The file's own line ending: CRLF when it has any, else LF. Inserted text uses it. */
export const eol = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");
/** `block`, written with LF, in the line ending `nl`. */
export const withEol = (block: string, nl: string): string => (nl === "\n" ? block : block.replaceAll("\n", nl));

/** Text with CRLF and CR as LF, and control characters other than tab and newline dropped. */
export function cleanText(text: string): string {
  // deno-lint-ignore no-control-regex -- dropping control characters is the point
  return String(text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

/**
 * An output kept to `limit` characters, with the cut marked: a quarter from its start, which
 * says what ran, and the rest from its end, where a failure or a result is. How many to keep is
 * the workbook's own choice (front-matter.ts readOutputLimit), not this file's.
 */
export function capOutput(text: string, limit: number): string {
  const t = cleanText(text);
  if (t.length <= limit) return t;
  const head = Math.floor(limit / 4);
  return `${t.slice(0, head)}\n… (${t.length - limit} characters cut) …\n${t.slice(head - limit)}`;
}

/**
 * A body as a block holds it, and as it reads back: without trailing newlines, which a fence
 * can't keep. Sign this, not the raw text, or the block won't verify.
 */
export const blockBody = (body: string): string => body.replace(/\n+$/, "");

/**
 * A workbook block as text. The Markdown writer picks a fence longer than any run of backticks in
 * the body, so nothing inside can close it. Attribute values must not contain whitespace.
 */
export function blockText(kind: BlockKind, id: string | undefined, attrs: BlockAttrs, body: string): string {
  const pairs = Object.entries(attrs).filter(([, value]) => value !== undefined && value !== "");
  const meta = [id, ...pairs.map(([key, value]) => `${key}=${value}`)].filter(Boolean).join(" ");
  return toMarkdown({ type: "code", lang: kind, meta: meta || null, value: blockBody(body) }).trimEnd();
}
