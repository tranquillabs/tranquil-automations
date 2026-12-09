// A workbook's front matter: YAML, read by a YAML library (ADR-0033). This is where its untyped
// values are read by name: Tranquil knows a few keys (KnownKey) and ignores the rest.
import type { Root, Yaml } from "mdast";
import { parseDocument } from "yaml";
import type { Doc, FrontMatter, KnownKey, TemplateOrigin } from "../types/format.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isText = (value: unknown): value is string => typeof value === "string";

/**
 * A value as the text a person would have typed, or null when it holds none. A number or
 * `true` in YAML is the word for it: `default: 3` and `default: "3"` mean the same to a form.
 */
export function textOf(value: unknown): string | null {
  const text = typeof value === "number" || typeof value === "boolean" ? String(value) : isText(value) ? value.trim() : "";
  return text === "" ? null : text;
}

/** The front matter's node: the tree's first, when the file starts with one. */
export function frontMatterNode(tree: Root): Yaml | null {
  const [first] = tree.children;
  return first?.type === "yaml" ? first : null;
}

/** The front matter's values, and what is wrong with how it is written. Empty when the file has none. */
export function readFrontMatter(tree: Root, text: string): { values: FrontMatter; problems: string[] } {
  const node = frontMatterNode(tree);
  // A file that opens with `---` and never closes it has no front matter: the parser reads a rule.
  if (!node) return { values: {}, problems: text.startsWith("---") ? ["front matter: no closing ---"] : [] };
  const yaml = parseDocument(node.value);
  if (yaml.errors.length) {
    // The library's line counts from the front matter's first line, which is the file's second.
    const problems = yaml.errors.map((error) =>
      `front matter, line ${(error.linePos?.[0].line ?? 0) + 1}: ${error.message.split(" at line ")[0]}`
    );
    return { values: {}, problems };
  }
  const values: unknown = yaml.toJS();
  if (values === null || values === undefined) return { values: {}, problems: [] };
  if (!isRecord(values)) return { values: {}, problems: ['front matter: must be "key: value" lines'] };
  return { values, problems: [] };
}

/** One of the front-matter keys Tranquil knows, by its name: a misspelled one doesn't compile. */
export const known = (frontMatter: FrontMatter, key: KnownKey): unknown => frontMatter[key];

// A step's output is written into the workbook, and an LLM working in the workbook reads the
// whole file each time it wakes. So an output is kept to a budget, which a workbook sets for
// itself with `output-limit:` in its front matter, in characters; a template can set it for the
// workbooks made from it. This is the budget of a workbook that sets none: about 4,000 tokens.
// It is a judgment, not a measurement.
export const DEFAULT_OUTPUT_LIMIT = 16_000;

/**
 * How many characters of a step's output to keep: the workbook's `output-limit:`, or the
 * default, and what is wrong with the key when it isn't a whole number above zero.
 */
export function readOutputLimit(frontMatter: FrontMatter): { limit: number; problems: string[] } {
  const given = known(frontMatter, "output-limit");
  if (given === undefined) return { limit: DEFAULT_OUTPUT_LIMIT, problems: [] };
  if (typeof given === "number" && Number.isInteger(given) && given > 0) return { limit: given, problems: [] };
  const problem = `output-limit: must be a whole number of characters above zero. Using ${DEFAULT_OUTPUT_LIMIT}.`;
  return { limit: DEFAULT_OUTPUT_LIMIT, problems: [problem] };
}

/** Whether the workbook is a template: Tranquil never runs its steps or writes to it. */
export const isTemplate = (doc: Doc): boolean => known(doc.frontMatter, "template") === true;

/** The template a workbook says it was made from, and its hash then, or null when it names none. */
export function originOf(doc: Doc): TemplateOrigin | null {
  const path = known(doc.frontMatter, "from");
  const hash = known(doc.frontMatter, "from-hash");
  return isText(path) && isText(hash) ? { path, hash } : null;
}
