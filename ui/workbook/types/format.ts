// The shapes of the workbook file format (../format/, ADR-0030, ADR-0033). Types only.
import type { Root } from "mdast";

/** The fenced blocks a workbook gives meaning to, named by the first word of the info string. */
export type BlockKind = "run" | "file" | "output" | "message" | "reply";

/**
 * A workbook's front matter as YAML gave it: any key, any value. Tranquil reads only the keys it
 * knows (KnownKey), and checks each value where it is read (../format/front-matter.ts).
 */
export type FrontMatter = Record<string, unknown>;

/** One of the workbook's own fenced blocks: a top-level fence, at column 1, of a known kind. */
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
  /** `run` and `file` only: the one path the body holds, or null when it holds none or several. */
  path?: string | null;
  /** `run` only: the id is present, kebab-case and unused before, and the body is one path. */
  stepOk?: boolean;
}

/** A GFM task-list item: a checkbox the view draws. */
export interface Task {
  /** Its position among the workbook's tasks, in the order the view draws them. */
  index: number;
  /** Its 1-based line. */
  line: number;
  checked: boolean;
  /** The character offset of the box's mark: the space or the `x`. */
  offset: number;
}

/** A workbook, parsed once: the tree the view draws, and what Tranquil reads from it. */
export interface Doc {
  /** The Markdown syntax tree. Every position in it is a position in the file. */
  tree: Root;
  /** Empty when the file has none. */
  frontMatter: FrontMatter;
  blocks: Block[];
  tasks: Task[];
  /** The first top-level `# ` heading's text. */
  title: string | null;
  /** How many characters of a step's output are kept in this workbook: its `output-limit:`, or the default. */
  outputLimit: number;
  warnings: string[];
}

/** The front-matter keys only a template has. A workbook made from one doesn't carry them. */
export type TemplateKey = "template" | "name" | "folder" | "inputs";

/** The front-matter keys that say which template a workbook was made from, and its hash then. */
export type OriginKey = "from" | "from-hash";

/** Every front-matter key Tranquil itself reads or writes. It ignores any other. */
export type KnownKey = TemplateKey | OriginKey | "rules" | "output-limit";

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

/** Attribute values a block is written with; undefined ones are left out. Values hold no whitespace. */
export type BlockAttrs = Record<string, string | undefined>;
