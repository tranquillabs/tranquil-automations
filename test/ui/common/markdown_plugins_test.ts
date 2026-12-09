// The shared Markdown component's own steps (ui/common/markdown/plugins.ts): the pipeline draws
// a tree it is given, task boxes are numbered in order, and only the top-level element that
// starts where the caller says becomes an insert.
import { assertEquals } from "jsr:@std/assert@^1";
import { insertsAt, numberTasks, useTree } from "tranquil-automations/ui/common/markdown/plugins.ts";
import type { HastElement, HastNode } from "tranquil-automations/ui/common/types/hast.ts";

const el = (
  tagName: string,
  properties: Record<string, unknown> = {},
  children: HastNode[] = [],
): HastElement => ({
  type: "element",
  tagName,
  properties,
  children,
});
const text = (value: string): HastNode => ({ type: "text", value });

Deno.test("task boxes are numbered in document order, nested lists included", () => {
  const box = () => el("input", { type: "checkbox", checked: false, disabled: true });
  const tree: HastNode = {
    type: "root",
    children: [
      el("ul", {}, [
        el("li", {}, [box(), text("one"), el("ul", {}, [el("li", {}, [box(), text("two")])])]),
        el("li", {}, [box()]),
      ]),
    ],
  };
  numberTasks()(tree);
  const found: unknown[] = [];
  const walk = (n: HastNode) => {
    if (n.type === "element" && n.tagName === "input") found.push(n.properties.taskIndex);
    if ("children" in n && n.children) n.children.forEach(walk);
  };
  walk(tree);
  assertEquals(found, [0, 1, 2]);
});

Deno.test("the pipeline's parser returns the tree it was given, whatever the text", () => {
  const tree = { type: "root", children: [] };
  const processor: { parser?: (text: string) => unknown } = {};
  useTree.call(processor, tree);
  assertEquals(processor.parser?.("ignored") === tree, true);
});

Deno.test("only the top-level element that starts at one of the given offsets becomes an insert", () => {
  const at = (offset: number, node: HastElement): HastElement => ({ ...node, position: { start: { offset } } });
  const tree: HastNode = {
    type: "root",
    children: [
      at(0, el("h1", {}, [text("Title")])),
      at(10, el("pre", {}, [el("code", {}, [text("scripts/a.ts")])])), // a block: starts at 10
      at(40, el("pre", {}, [el("code", {}, [text("ordinary code")])])), // not a start
      at(70, el("blockquote", {}, [at(90, el("pre", {}, [text("quoted, at a start, but not top-level")]))])),
      el("p", {}, [text("no position")]),
      at(120, el("pre", {}, [text("the second block")])),
    ],
  };
  insertsAt([10, 90, 120])(tree);
  const children = tree.type === "root" ? tree.children ?? [] : [];
  assertEquals(children.map((n) => (n.type === "element" ? n.tagName : n.type)), ["h1", "tq-insert", "pre", "blockquote", "p", "tq-insert"]);
  // Each insert carries the index of its offset in the list, which is the block's index.
  assertEquals(children.flatMap((n) => (n.type === "element" && n.tagName === "tq-insert" ? [n.properties.index] : [])), [0, 2]);
  const quote = children[3];
  assertEquals(quote.type === "element" ? quote.children.map((c) => (c.type === "element" ? c.tagName : "")) : [], ["pre"]);
});
