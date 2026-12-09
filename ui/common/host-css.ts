// Points a built stylesheet at a shadow root. Two things differ there from a document:
// - It has no document root, so rules on :root, html or body (Tailwind's theme variables,
//   Skeleton's base styles) move to :host.
// - It ignores @property, which is how Tailwind gives its own variables their starting values
//   (a border's style, a ring's and a shadow's parts). Without them `border` draws no border and
//   a ring or shadow draws nothing. Tailwind also writes those values as plain declarations for
//   browsers without @property, behind an @supports test in its `properties` layer; here that
//   test is dropped, so they always apply.
// Everything else is left as it is.
// Usage: deno run --allow-read=<file> --allow-write=<file> host-css.ts <file.css>

/** A rule's prelude and block, or a statement (no block) ending in ";". */
interface Node {
  prelude: string;
  body: string | null;
}

const COMMENTS = /\/\*[\s\S]*?\*\//g;
const GROUP = /^@(layer|media|supports|container)\b/;
const DOCUMENT_ROOT = /^(:root|html|body)(?![\w-])/;
const PROPERTIES_LAYER = /^@layer properties\b/;

/** Where a run of text ends: at `stop` outside strings and comments, or the end of the text. */
function scan(text: string, from: number, stop: (c: string, depth: number) => boolean): number {
  let quote = "";
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return text.length;
      i = end + 1;
    } else if (stop(c, depth)) return i;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
  }
  return text.length;
}

/** The rules and statements in a list of rules. */
function split(text: string): Node[] {
  const out: Node[] = [];
  let i = 0;
  while (i < text.length) {
    const j = scan(text, i, (c) => c === "{" || c === ";");
    const prelude = text.slice(i, j).replace(COMMENTS, "").trim();
    if (j >= text.length || text[j] === ";") {
      if (prelude) out.push({ prelude, body: null });
      i = j + 1;
      continue;
    }
    const k = scan(text, j + 1, (c, depth) => c === "}" && depth === 0);
    out.push({ prelude, body: text.slice(j + 1, k) });
    i = k + 1;
  }
  return out;
}

/** A selector list split at its top-level commas. */
function selectors(prelude: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      out.push(prelude.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(prelude.slice(start).trim());
  return out;
}

/** The rules of Tailwind's `properties` layer with each @supports test dropped and its rules kept. */
function unconditional(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => (node.body !== null && node.prelude.startsWith("@supports") ? split(node.body) : [node]));
}

function toHost(nodes: Node[]): string {
  return nodes.map(({ prelude, body }) => {
    if (body === null) return `${prelude};`;
    if (PROPERTIES_LAYER.test(prelude)) return `${prelude} {\n${toHost(unconditional(split(body)))}\n}`;
    if (GROUP.test(prelude)) return `${prelude} {\n${toHost(split(body))}\n}`;
    if (prelude.startsWith("@")) return `${prelude} {${body}}`;
    const list = [...new Set(selectors(prelude).map((s) => s.replace(DOCUMENT_ROOT, ":host")))];
    return `${list.join(", ")} {${body}}`;
  }).join("\n");
}

/** A built stylesheet's text, pointed at a shadow root. */
export function hostCss(css: string): string {
  return toHost(split(css)) + "\n";
}

if (import.meta.main) {
  const [file] = Deno.args;
  if (!file) throw new Error("usage: host-css.ts <file.css>");
  Deno.writeTextFileSync(file, hostCss(Deno.readTextFileSync(file)));
}
