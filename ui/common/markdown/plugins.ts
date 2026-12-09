// Steps in the pipeline that draws Markdown (Markdown.svelte): one that gives the pipeline a tree
// parsed earlier, and two on the HTML tree built from it, run after the sanitizer. Plain
// functions, with no packages of their own, so they're tested directly.
import type { HastElement, HastNode } from "../types/hast.ts";

type Transformer = (tree: HastNode) => void;

function walk(node: HastNode, visit: (node: HastNode) => void): void {
  visit(node);
  if ("children" in node && node.children) { for (const child of node.children) walk(child, visit); }
}

/**
 * Makes the pipeline draw `tree`, a Markdown syntax tree parsed earlier (parse.ts), in place of
 * parsing text itself: unified takes its parser from `this.parser`, and this one returns the
 * tree whatever text it is given. So what is drawn is what was read (ADR-0033).
 */
export function useTree(this: { parser?: unknown }, tree: unknown): void {
  this.parser = () => tree;
}

/**
 * Numbers the task-list checkboxes in document order (`taskIndex`), so each one can say which
 * task it is when it's clicked.
 */
export function numberTasks(): Transformer {
  return (tree) => {
    let n = 0;
    walk(tree, (node) => {
      if (node.type === "element" && node.tagName === "input" && node.properties.type === "checkbox") {
        node.properties.taskIndex = n++;
      }
    });
  };
}

/**
 * Replaces the top-level element that starts at each of `starts` (offsets into the text the
 * tree was parsed from) with a `tq-insert` element carrying that offset's index, which the
 * renderer draws with the caller's component. An element is found by where it is, which only
 * the parse decides, so nothing written in the document can pose as one.
 */
export function insertsAt(starts: readonly number[]): Transformer {
  return (tree) => {
    if (!("children" in tree) || !tree.children) return;
    tree.children = tree.children.map((child) => {
      const at = child.type === "element" ? child.position?.start.offset : undefined;
      const index = at === undefined ? -1 : starts.indexOf(at);
      if (index < 0) return child;
      const insert: HastElement = { type: "element", tagName: "tq-insert", properties: { index }, children: [] };
      return insert;
    });
  };
}
