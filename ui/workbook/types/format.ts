// The shapes of the workbook file format (../format.ts, ADR-0030). Types only.

/** The fenced blocks a workbook gives meaning to, named by the first word of the info string. */
export type BlockKind = "run" | "file" | "output" | "message" | "reply";

/** A front-matter value: a scalar, a flow list (`[a, b]`), or a block list of scalars or one-level maps. */
export type FrontMatterScalar = string | boolean | string[];
export type FrontMatterValue = FrontMatterScalar | (FrontMatterScalar | Record<string, FrontMatterScalar>)[];
export type FrontMatter = Record<string, FrontMatterValue>;

/** One of the workbook's own fenced blocks. */
export interface Block {
  kind: BlockKind;
  /** The second word of the info string: a step id on `run` and `output`. */
  id: string | undefined;
  /** `key=value` words in the info string, such as `sig` and `at`. */
  attrs: Record<string, string>;
  /** The text between the fences, with CRLF turned into LF. */
  body: string;
  /** Character offsets spanning the whole block, fences included (and not a CRLF's `\r`). */
  start: number;
  end: number;
  /** The 1-based line of the opening fence. */
  line: number;
  /** The opening fence's marker, such as ```` ``` ```` or `~~~~`. */
  fence: string;
  /** `run` and `file` only: the one path the body holds, or null when it holds none or several. */
  path?: string | null;
  /** `run` only: the id is present, kebab-case and unused before, and the body is one path. */
  stepOk?: boolean;
}

/** Any other fenced code block. The renderer cuts its info string to one safe word. */
export interface Fence {
  marker: string;
  info: string;
  /** The 0-based line of the opening fence. */
  line: number;
  /** The 0-based line of the closing fence, or null when the block runs to the end of the file. */
  closeLine: number | null;
}

/** A GFM task-list item outside code. */
export interface Task {
  /** Its position among the workbook's tasks. */
  index: number;
  /** Its 1-based line. */
  line: number;
  checked: boolean;
  /** The character offset of the box's mark: the space or the `x`. */
  offset: number;
}

export interface Doc {
  /** Empty when the file has none. */
  frontMatter: FrontMatter;
  /** The offset where the Markdown after the front matter starts. */
  bodyStart: number;
  blocks: Block[];
  fences: Fence[];
  tasks: Task[];
  /** The first `# ` heading outside code. */
  title: string | null;
  warnings: string[];
}

/** The front-matter keys only a template has. A workbook made from one doesn't carry them. */
export type TemplateKey = "template" | "name" | "folder" | "inputs";

/** The front-matter keys that say which template a workbook was made from, and its hash then. */
export type OriginKey = "from" | "from-hash";

/** Every front-matter key Tranquil itself reads or writes. It ignores any other. */
export type KnownKey = TemplateKey | OriginKey | "rules";

/** The tokens Tranquil fills itself, beside one per input. */
export type BuiltInToken = "date" | "time";

/** Something a template asks for when a workbook is made from it: one entry of its `inputs:`. */
export interface TemplateInput {
  /** The key the answer is filed under, and the token (`{{id}}`) it fills. */
  id: string;
  label: string;
  required: boolean;
  /** What the field starts with; empty when the template gives none. */
  default: string;
  /** The answers allowed; empty when any text is. */
  choices: string[];
}

/** A template (a workbook whose front matter has `template: true`), as its front matter declares it. */
export interface Template {
  /** The new workbook's file name, with tokens; null to name it after the template and the date. */
  name: string | null;
  /** Where new workbooks go, relative to the template; null for the template's own folder. */
  folder: string | null;
  inputs: TemplateInput[];
  /** What is wrong with the declaration. No workbook is made while there is any. */
  problems: string[];
}

/** The template a workbook is made from: its path relative to the workbook, and its text's hash. */
export interface TemplateOrigin {
  path: string;
  hash: string;
}

/** A workbook's text made from a template, or why it can't be made. */
export type Stamped =
  | {
    ok: true;
    text: string;
    /** Its file name, without `.workbook.md`. */
    name: string;
    /** Every input's answer as written, by id. */
    answers: Record<string, string>;
  }
  | { ok: false; reason: string };

/** A check, and what to say when it finds something wrong; both are given the thing checked. */
export type Rule<Subject> = readonly [wrong: (subject: Subject) => boolean, say: (subject: Subject) => string];

/** A template's input beside what its id is checked against. */
export interface DeclaredInput {
  input: TemplateInput;
  frontMatter: FrontMatter;
  /** The ids of the inputs declared before it. */
  earlier: readonly string[];
}

/** An input with the answer given for it: as it was typed, and as it will be written. */
export interface Answered {
  input: TemplateInput;
  typed: string;
  answer: string;
}

/** A top-level key of the front matter with the lines under it, as written. */
export interface FrontMatterEntry {
  /** Null for lines before the first key. */
  key: string | null;
  lines: string[];
}

/** Attribute values a block is written with; undefined ones are left out. Values hold no whitespace. */
export type BlockAttrs = Record<string, string | undefined>;
