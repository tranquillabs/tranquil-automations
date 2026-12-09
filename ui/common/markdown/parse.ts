// The one place Markdown is parsed (ADR-0033): micromark, with GitHub's extensions (tables, task
// lists, strikethrough, autolinks, footnotes) and YAML front matter, into a syntax tree whose
// positions are positions in the text. Whatever draws Markdown or reads structure from it starts
// from this tree, so nothing is parsed twice, or by two sets of rules. Plain TypeScript with no
// Svelte or CSS, so feature code and Deno tests can use it (through ../core.ts).
import type { Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";

/** The syntax tree of `text`. Front matter, when the text starts with one, is its first node. */
export function parseMarkdown(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfm(), frontmatter(["yaml"])],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(["yaml"])],
  });
}
