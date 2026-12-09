// The workbook file format (ADR-0030): a Markdown file whose front matter names the web pages it
// works on, and whose fenced blocks of a few known kinds are steps, outputs, data views and the
// conversation. Pure: no disk, no DOM, no Pulsar, so it's tested directly and shared with
// tranquil-llm's guide test. It also makes the edits Tranquil writes into a workbook.
import { workbookName } from "tranquil-automations/deno/workbook-file.ts";
import type {
  Answered,
  Block,
  BlockAttrs,
  BlockKind,
  BuiltInToken,
  DeclaredInput,
  Doc,
  Fence,
  FrontMatter,
  FrontMatterEntry,
  FrontMatterScalar,
  FrontMatterValue,
  KnownKey,
  OriginKey,
  Rule,
  Stamped,
  Task,
  Template,
  TemplateInput,
  TemplateKey,
  TemplateOrigin,
} from "./types/format.ts";

export const BLOCK_KINDS: readonly BlockKind[] = ["run", "file", "output", "message", "reply"];
export const STEP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// A fence opens only at column 0. Indented and quoted fences are ordinary code (or text), so
// nothing inside a message or an output can ever become a live block.
const FENCE = /^(`{3,}|~{3,})(.*)$/;
// A front-matter line that is `key: value`, or `key:` alone.
const KEY_VALUE = /^([A-Za-z][\w-]*):\s*(.*)$/;
const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]\s/;

const isBlockKind = (word: string): word is BlockKind => (BLOCK_KINDS as readonly string[]).includes(word);

/** The lines of `text` without their endings, LF or CRLF. Nothing else here looks for a `\r`. */
const linesOf = (text: string): string[] =>
  text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));

/** Whether `line` closes a fence opened with `marker`: only the marker's character, at least as many. */
function closesFence(line: string, marker: string): boolean {
  const run = line.trimEnd();
  return run.length >= marker.length && run === marker[0].repeat(run.length);
}

// --- Front matter: plain `key: value` lines, lists, and lists of one-level maps. -------------

function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

function scalar(s: string): FrontMatterScalar {
  const t = s.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t.startsWith("[") && t.endsWith("]")) {
    const inner = t.slice(1, -1).trim();
    return inner === "" ? [] : inner.split(",").map(unquote);
  }
  return unquote(t);
}

/** The lines between the opening and closing `---`. */
export function parseFrontMatter(lines: string[]): { data: FrontMatter; warnings: string[] } {
  const data: FrontMatter = {};
  const warnings: string[] = [];
  let list: (FrontMatterScalar | Record<string, FrontMatterScalar>)[] | null = null; // the block list being filled
  let item: Record<string, FrontMatterScalar> | null = null; // the current map item in a list of maps
  for (const raw of lines) {
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    const top = raw.match(KEY_VALUE);
    if (top) {
      list = null;
      item = null;
      if (top[2] === "") {
        list = [];
        data[top[1]] = list;
      } else {
        data[top[1]] = scalar(top[2]);
      }
      continue;
    }
    const entry = raw.match(/^\s+-\s+(.*)$/);
    if (entry && list) {
      const pair = entry[1].match(KEY_VALUE);
      if (pair) {
        item = { [pair[1]]: scalar(pair[2]) };
        list.push(item);
      } else {
        item = null;
        list.push(scalar(entry[1]));
      }
      continue;
    }
    const more = raw.match(/^\s{2,}([A-Za-z][\w-]*):\s*(.*)$/);
    if (more && item) {
      item[more[1]] = scalar(more[2]);
      continue;
    }
    warnings.push(`front matter: can't read "${raw.trim()}"`);
  }
  return { data, warnings };
}

// --- Blocks ------------------------------------------------------------------------------------

// `output read-form sig=abc` → { kind: "output", id: "read-form", attrs: { sig: "abc" } }.
function parseInfo(info: string): { kind: string; id: string | undefined; attrs: Record<string, string> } {
  const words = info.trim().split(/\s+/).filter(Boolean);
  const kind = words[0] || "";
  const attrs: Record<string, string> = {};
  const rest: string[] = [];
  for (const w of words.slice(1)) {
    const eq = w.indexOf("=");
    if (eq > 0) attrs[w.slice(0, eq)] = w.slice(eq + 1);
    else rest.push(w);
  }
  return { kind, id: rest[0], attrs };
}

/** Parses a workbook's text: its front matter, its own blocks, other fences, tasks and title. */
export function parseDoc(text: string): Doc {
  const src = String(text);
  const warnings: string[] = [];
  const lines = linesOf(src);
  // Offsets of each line's start, so blocks can carry character offsets.
  const starts = [0];
  for (let nl = src.indexOf("\n"); nl >= 0; nl = src.indexOf("\n", nl + 1)) starts.push(nl + 1);

  let frontMatter: FrontMatter = {};
  let first = 0;
  if (lines.length > 1 && lines[0] === "---") {
    const close = lines.indexOf("---", 1);
    if (close > 0) {
      const fm = parseFrontMatter(lines.slice(1, close));
      frontMatter = fm.data;
      warnings.push(...fm.warnings);
      first = close + 1;
    } else {
      warnings.push("front matter: no closing ---");
    }
  }

  const blocks: Block[] = [];
  const fences: Fence[] = [];
  const tasks: Task[] = [];
  let title: string | null = null;
  for (let i = first; i < lines.length; i++) {
    const open = lines[i].match(FENCE);
    if (!open) {
      const t = lines[i].match(TASK);
      if (t) {
        tasks.push({
          index: tasks.length,
          line: i + 1,
          checked: t[2] !== " ",
          offset: starts[i] + t[1].length + 1,
        });
      }
      if (title === null) {
        const h = lines[i].match(/^#\s+(.+?)\s*#*\s*$/);
        if (h) title = h[1];
      }
      continue;
    }
    const marker = open[1];
    let j = i + 1;
    while (j < lines.length && !closesFence(lines[j], marker)) j++;
    const closed = j < lines.length;
    const body = lines.slice(i + 1, j).join("\n");
    const end = closed ? starts[j] + lines[j].length : src.length; // before a CRLF's \r
    const info = parseInfo(open[2]);
    if (isBlockKind(info.kind)) {
      if (!closed) warnings.push(`line ${i + 1}: the ${info.kind} block has no closing fence`);
      blocks.push({
        kind: info.kind,
        id: info.id,
        attrs: info.attrs,
        body,
        start: starts[i],
        end,
        line: i + 1,
        fence: marker,
      });
    } else {
      fences.push({ marker, info: open[2], line: i, closeLine: closed ? j : null });
    }
    i = closed ? j : lines.length;
  }

  checkBlocks(blocks, warnings);
  return {
    frontMatter,
    bodyStart: first < lines.length ? starts[first] : src.length,
    blocks,
    fences,
    tasks,
    title,
    warnings,
  };
}

// Step ids are required and unique; run and file bodies are one path.
function checkBlocks(blocks: Block[], warnings: string[]): void {
  const seen = new Map<string, number>();
  for (const b of blocks) {
    if (b.kind === "run") {
      if (!b.id) {
        warnings.push(
          `line ${b.line}: this run block has no step id. Write one after "run", as in "run read-form".`,
        );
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
}

// --- Text for the renderer ---------------------------------------------------------------------

export function placeholder(nonce: string, n: number): string {
  return `WB${nonce}N${n}`;
}

/**
 * The Markdown the view renders: the body without front matter, each workbook block replaced by
 * a paragraph holding a placeholder (`WB<nonce>N<index>`), and every other fence's info string cut
 * to one plain word. The nonce is new on every render, so text in the workbook can't pose as a
 * placeholder.
 */
export function renderSource(text: string, doc: Doc, nonce: string): string {
  const src = String(text);
  const lines = src.split("\n");
  for (const f of doc.fences) {
    const word = (f.info.trim().split(/\s+/)[0] || "").replace(/[^\w+#.-]/g, "");
    lines[f.line] = f.marker + word;
  }
  // Rebuild from the edited lines, then cut the blocks out by line range (fence lines are never
  // inside a workbook block, so the edits above don't move block lines).
  const out: string[] = [];
  let skipUntil = -1;
  const byLine = new Map(doc.blocks.map((b, n) => [b.line - 1, { b, n }]));
  const firstLine = src.slice(0, doc.bodyStart).split("\n").length - 1;
  for (let i = firstLine; i < lines.length; i++) {
    if (i <= skipUntil) continue;
    const hit = byLine.get(i);
    if (hit) {
      out.push("", placeholder(nonce, hit.n), "");
      skipUntil = i + src.slice(hit.b.start, hit.b.end).split("\n").length - 1;
      continue;
    }
    out.push(lines[i]);
  }
  return out.join("\n");
}

// --- Edits Tranquil makes -----------------------------------------------------------------------
//
// Each takes the file's text and returns the new text; the caller writes it (disk.ts writeDoc).
// Inserted text uses the file's own line endings.

// An output longer than these two together keeps this much of its start and of its end.
const OUTPUT_HEAD = 4000;
const OUTPUT_TAIL = 12000;
const OUTPUT_CAP = OUTPUT_HEAD + OUTPUT_TAIL;

const eol = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
const withEol = (block: string, nl: string) => (nl === "\n" ? block : block.replace(/\n/g, nl));

/** Text with CRLF and CR as LF, and control characters other than tab and newline dropped. */
function cleanText(text: string): string {
  // deno-lint-ignore no-control-regex -- dropping control characters is the point
  return String(text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

/** An output cut to the cap: its first 4,000 and last 12,000 characters, with the cut marked. */
export function capOutput(text: string): string {
  const t = cleanText(text);
  if (t.length <= OUTPUT_CAP) return t;
  return `${t.slice(0, OUTPUT_HEAD)}\n… (${t.length - OUTPUT_HEAD - OUTPUT_TAIL} characters cut) …\n${
    t.slice(-OUTPUT_TAIL)
  }`;
}

/**
 * A body as a block holds it, and as it reads back: without trailing newlines, which a fence
 * can't keep. Sign this, not the raw text, or the block won't verify.
 */
export const blockBody = (body: string): string => body.replace(/\n+$/, "");

/**
 * A workbook block as text. The fence is longer than any run of backticks in the body, so nothing
 * inside can close it. Attribute values must not contain whitespace.
 */
export function blockText(kind: BlockKind, id: string | undefined, attrs: BlockAttrs, body: string): string {
  const longest = Math.max(2, ...(body.match(/`+/g) || []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const words = Object.entries(attrs).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) =>
    `${k}=${v}`
  );
  return `${fence}${[kind, id, ...words].filter(Boolean).join(" ")}\n${blockBody(body)}\n${fence}`;
}

const after = (text: string, at: number, block: string) => {
  const nl = eol(text);
  return text.slice(0, at) + nl + nl + withEol(block, nl) + text.slice(at);
};

/** `text` without what is from `start` to `end`, or the blank lines that set it off. */
const cut = (text: string, start: number, end: number) => {
  const before = text.slice(0, start).trimEnd();
  return before ? before + text.slice(end) : text.slice(end).trimStart();
};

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
  const doc = parseDoc(text);
  const at = stepId
    ? [
      doc.blocks.findIndex((b) => b.kind === "output" && b.id === stepId),
      doc.blocks.findIndex((b) => b.kind === "run" && b.id === stepId),
    ]
      .find((i) => i >= 0)
    : undefined;
  if (at === undefined) {
    const nl = eol(text);
    return `${text.replace(/\s+$/, "")}${nl}${nl}${withEol(block, nl)}${nl}`;
  }
  let last = doc.blocks[at];
  for (const next of doc.blocks.slice(at + 1)) {
    if (
      (next.kind !== "message" && next.kind !== "reply") || text.slice(last.end, next.start).trim() !== ""
    ) break;
    last = next;
  }
  return after(text, last.end, block);
}

// --- Templates ---------------------------------------------------------------------------------
//
// A template is a workbook whose front matter has `template: true`. It declares what a new
// workbook needs (its inputs, its name, its folder) in that front matter, as a script declares
// its permissions in its header, and Tranquil makes each workbook from it without changing it.
//
// What may be declared and what may be answered are tables of rules, each a check and what to
// say when it finds something wrong. Making a workbook's text is then three steps on plain
// values: fill the tokens, keep the front matter's entries a workbook carries, add its own.

// An input's id is a front-matter key and a token, so it starts with a letter and is kebab-case.
const INPUT_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
// The keys only a template has, each once: the compiler rejects a missing or an extra one.
const TEMPLATE_KEYS: Record<TemplateKey, true> = { template: true, name: true, folder: true, inputs: true };
// Every key and token Tranquil uses itself, which no input may take. Each once, as above.
const TAKEN: Record<KnownKey | BuiltInToken, true> = { ...TEMPLATE_KEYS, from: true, "from-hash": true, rules: true, date: true, time: true };

/** One of the front-matter keys Tranquil knows, by its name: a misspelled one doesn't compile. */
const known = (frontMatter: FrontMatter, key: KnownKey): FrontMatterValue | undefined => frontMatter[key];
// A token: `{{name}}`.
const TOKEN = /\{\{([a-z][a-z0-9-]*)\}\}/g;

// What can be wrong with an input's id. The first that applies is reported.
const ID_RULES: readonly Rule<DeclaredInput>[] = [
  [({ input }) => !INPUT_ID.test(input.id), ({ input }) => `input id "${input.id}" must be kebab-case and start with a letter`],
  [({ input }) => Object.hasOwn(TAKEN, input.id), ({ input }) => `input id "${input.id}" is a name Tranquil uses itself`],
  [
    ({ input, frontMatter }) => Object.hasOwn(frontMatter, input.id),
    ({ input }) => `input id "${input.id}" is already a key in this front matter`,
  ],
  [({ input, earlier }) => earlier.includes(input.id), ({ input }) => `input id "${input.id}" is used twice`],
];
// What else can be wrong with an input.
const INPUT_RULES: readonly Rule<DeclaredInput>[] = [
  [
    ({ input }) => input.choices.length > 0 && input.default !== "" && !input.choices.includes(input.default),
    ({ input }) => `${input.label}: its default, "${input.default}", isn't one of its choices`,
  ],
];
// Why an answer can't be used. The first that applies is what the form shows.
const ANSWER_RULES: readonly Rule<Answered>[] = [
  [({ typed }) => /[\r\n]/.test(typed), ({ input }) => `${input.label} can't hold a line break.`],
  [({ input, answer }) => input.required && answer === "", ({ input }) => `${input.label} is required.`],
  [
    ({ input, answer }) => input.choices.length > 0 && !input.choices.includes(answer),
    ({ input }) => `${input.label} must be one of: ${input.choices.join(", ")}.`,
  ],
];

/** What the first of `rules` to find something wrong with `subject` says, or undefined when none does. */
function firstProblem<Subject>(rules: readonly Rule<Subject>[], subject: Subject): string | undefined {
  return rules.find(([wrong]) => wrong(subject))?.[1](subject);
}

const isText = (value: unknown): value is string => typeof value === "string";
const words = (value: unknown) => (isText(value) && value.trim() ? value.trim() : null);

/** Whether the workbook is a template: Tranquil never runs its steps or writes to it. */
export const isTemplate = (doc: Doc): boolean => known(doc.frontMatter, "template") === true;

/** The template a workbook says it was made from, and its hash then, or null when it names none. */
export function originOf(doc: Doc): TemplateOrigin | null {
  const path = known(doc.frontMatter, "from");
  const hash = known(doc.frontMatter, "from-hash");
  return isText(path) && isText(hash) ? { path, hash } : null;
}

/**
 * One item of `inputs:` as an input, or what is wrong with how it is written. This is where the
 * front matter's untyped values become a TemplateInput.
 */
function readInput(item: FrontMatterScalar | Record<string, FrontMatterScalar>, n: number): TemplateInput | string {
  if (typeof item !== "object" || Array.isArray(item)) return `input ${n + 1} must start with "- id:"`;
  const id = words(item.id);
  const label = words(item.label);
  if (!id || !label) return `input ${n + 1} needs an id and a label`;
  const choices = Array.isArray(item.choices) ? item.choices : [];
  if (item.choices !== undefined && !choices.length) return `${label}: choices must be a list, as in "choices: [basic, pro]"`;
  // A default of true or false was read as a boolean; as a field's text it is the word.
  const preset = typeof item.default === "boolean" ? String(item.default) : words(item.default) ?? "";
  return { id, label, required: item.required === true, default: preset, choices };
}

/** What a template declares, or null for a workbook that isn't one. Anything wrong is in `problems`. */
export function templateOf(doc: Doc): Template | null {
  if (!isTemplate(doc)) return null;
  const frontMatter = doc.frontMatter;
  const declared = known(frontMatter, "inputs") ?? [];
  const read = Array.isArray(declared) ? declared.map(readInput) : ['inputs: must be a list, each item starting with "- id:"'];
  const inputs = read.filter((item): item is TemplateInput => !isText(item));
  const checked = inputs.map((input, n): DeclaredInput => ({ input, frontMatter, earlier: inputs.slice(0, n).map((other) => other.id) }));
  const problems = [
    ...read.filter(isText),
    ...checked.flatMap((one) => [firstProblem(ID_RULES, one), firstProblem(INPUT_RULES, one)]).filter(isText),
  ];
  return { name: words(known(frontMatter, "name")), folder: words(known(frontMatter, "folder")), inputs, problems };
}

const two = (n: number) => String(n).padStart(2, "0");

/** A file name from text a person typed: no path separators, colons, control characters or leading dots. */
function cleanName(text: string): string {
  // deno-lint-ignore no-control-regex -- dropping control characters is the point
  return workbookName(text.replace(/[/\\:\u0000-\u001f\u007f]/g, "-")).trim().replace(/^\.+/, "");
}

/** The front matter of `text` as its entries: each top-level key with the lines under it, as written. */
function frontMatterEntries(text: string, doc: Doc): FrontMatterEntry[] {
  const head = linesOf(text.slice(0, doc.bodyStart));
  return head.slice(1, head.lastIndexOf("---")).reduce<FrontMatterEntry[]>((entries, line) => {
    const key = line.match(KEY_VALUE)?.[1] ?? null;
    const last = entries.at(-1);
    if (key !== null || !last) entries.push({ key, lines: [line] });
    else last.lines.push(line);
    return entries;
  }, []);
}

/**
 * A new workbook's text and file name, made from a template's text and the answers to its
 * inputs. `{{date}}`, `{{time}}` and each `{{<input id>}}` are filled everywhere, inside fences
 * too, in one pass, so an answer that itself holds a token stays as typed; any other `{{…}}` is
 * left alone. The front matter loses the keys only a template has and gains `from:`,
 * `from-hash:` and one key per input. An answer left out takes the input's default, or the
 * first of its choices.
 */
export function stampWorkbook(
  templateText: string,
  answers: Readonly<Record<string, string | undefined>>,
  now: Date,
  from: TemplateOrigin,
): Stamped {
  const doc = parseDoc(templateText);
  const template = templateOf(doc);
  if (!template) return { ok: false, reason: "This workbook isn't a template: its front matter has no \"template: true\"." };
  if (template.problems.length) return { ok: false, reason: `The template has a problem: ${template.problems[0]}.` };

  const answered = template.inputs.map((input): Answered => {
    const typed = answers[input.id] ?? (input.default || input.choices[0] || "");
    return { input, typed, answer: cleanText(typed).trim() };
  });
  const refused = answered.map((one) => firstProblem(ANSWER_RULES, one)).find(isText);
  if (refused) return { ok: false, reason: refused };
  const given = Object.fromEntries(answered.map(({ input, answer }) => [input.id, answer]));

  const builtIn: Record<BuiltInToken, string> = {
    date: `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
  };
  const tokens: Record<string, string> = { ...given, ...builtIn };
  const fill = (text: string) => text.replace(TOKEN, (whole, key: string) => (Object.hasOwn(tokens, key) ? tokens[key] : whole));

  const kept = frontMatterEntries(templateText, doc)
    .filter((entry) => entry.key === null || !Object.hasOwn(TEMPLATE_KEYS, entry.key))
    .flatMap((entry) => entry.lines)
    .map(fill);
  // Always quoted, so an answer such as "true" or "[a]" reads back as the text it is.
  const origin: Record<OriginKey, string> = { from: from.path, "from-hash": from.hash };
  const added = Object.entries({ ...origin, ...given }).map(([key, value]) => `${key}: "${value}"`);
  const text = ["---", ...kept, ...added, "---", ""].join(eol(templateText)) + fill(templateText.slice(doc.bodyStart));

  const base = workbookName(from.path.split("/").pop() ?? "");
  const name = cleanName(template.name ? fill(template.name) : `${base}-${builtIn.date}`);
  if (!name) return { ok: false, reason: "The template's name: gives an empty file name." };
  return { ok: true, text, name, answers: given };
}
