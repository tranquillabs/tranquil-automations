// Reading a workbook (ADR-0030, ADR-0033). The text is parsed once, into the tree the view
// draws, and everything Tranquil needs is read from that tree: the front matter, the workbook's
// own blocks, its checkboxes and its title. So what can run and what is drawn come from one
// parse. Pure: no disk, no DOM, no Pulsar.
import type { Code, ListItem } from "mdast";
import { toString } from "mdast-util-to-string";
import { parseMarkdown } from "tranquil-automations/ui/common/core.ts";
import { visit } from "unist-util-visit";
import type { Block, Doc, Task } from "../types/format.ts";
import { closesFence, infoWords, isBlockKind, STEP_ID } from "./blocks.ts";
import { readFrontMatter, readOutputLimit } from "./front-matter.ts";

// A checkbox is written `[x] ` before its item's text, so its mark is the third character back.
const BOX_MARK = 3;

/**
 * A fence as one of the workbook's own blocks, or null: only a fence at column 1 whose first
 * word is a known kind is one. An indented fence is ordinary code, and the caller passes only
 * top-level nodes, so a fence inside a quote, a list or an HTML block never is.
 */
function blockOf(node: Code): Block | null {
  const { position, lang } = node;
  if (!position || position.start.column !== 1 || !lang || !isBlockKind(lang)) return null;
  const { start, end } = position;
  if (start.offset === undefined || end.offset === undefined) return null;
  return {
    kind: lang,
    ...infoWords(node.meta),
    body: node.value.replaceAll("\r\n", "\n"),
    start: start.offset,
    end: end.offset,
    line: start.line,
  };
}

/** Whether a fence's source ends with its closing fence, and didn't just run to the end of the file. */
function fenceClosed(source: string): boolean {
  const marker = source.slice(0, [...source].findIndex((char) => char !== source[0]));
  const lastLine = source.slice(source.lastIndexOf("\n") + 1);
  return source.includes("\n") && closesFence(lastLine, marker);
}

// Step ids are required and unique; run and file bodies are one path.
function checkBlocks(blocks: Block[]): string[] {
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  for (const b of blocks) {
    if (b.kind === "run") {
      if (!b.id) {
        warnings.push(`line ${b.line}: this run block has no step id. Write one after "run", as in "run read-form".`);
      } else if (!STEP_ID.test(b.id)) warnings.push(`line ${b.line}: step id "${b.id}" must be kebab-case`);
      else if (seen.has(b.id)) {
        warnings.push(`line ${b.line}: step id "${b.id}" is already used on line ${seen.get(b.id)}`);
      } else seen.set(b.id, b.line);
    }
    if (b.kind === "run" || b.kind === "file") {
      const paths = b.body.split("\n").map((l) => l.trim()).filter(Boolean);
      b.path = paths.length === 1 ? paths[0] : null;
      if (paths.length !== 1) warnings.push(`line ${b.line}: a ${b.kind} block holds exactly one path`);
    }
  }
  for (const b of blocks) {
    if (b.kind === "run") {
      b.stepOk = Boolean(b.id && STEP_ID.test(b.id) && seen.get(b.id) === b.line && b.path);
    }
  }
  return warnings;
}

/** Parses a workbook's text: its tree, and its front matter, blocks, checkboxes and title. */
export function parseDoc(text: string): Doc {
  const src = String(text);
  const tree = parseMarkdown(src);
  const front = readFrontMatter(tree, src);

  const blocks = tree.children.flatMap((node) => (node.type === "code" ? blockOf(node) ?? [] : []));
  const unclosed = blocks.filter((block) => !fenceClosed(src.slice(block.start, block.end)))
    .map((block) => `line ${block.line}: the ${block.kind} block has no closing fence`);

  // Every checkbox, in the order the view draws them, so task 3 here is task 3 there.
  const tasks: Task[] = [];
  visit(tree, "listItem", (item: ListItem) => {
    const text = item.children[0]?.position?.start.offset;
    if (typeof item.checked !== "boolean" || text === undefined || !item.position) return;
    tasks.push({ index: tasks.length, line: item.position.start.line, checked: item.checked, offset: text - BOX_MARK });
  });

  const output = readOutputLimit(front.values);
  const heading = tree.children.find((node) => node.type === "heading" && node.depth === 1);
  return {
    tree,
    frontMatter: front.values,
    blocks,
    tasks,
    title: heading ? toString(heading) : null,
    outputLimit: output.limit,
    warnings: [...front.problems, ...output.problems, ...unclosed, ...checkBlocks(blocks)],
  };
}
