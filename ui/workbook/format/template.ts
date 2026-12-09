// Templates (ADR-0031). A template is a workbook whose front matter has `template: true`. It
// declares what a new workbook needs (its inputs, its name, its folder) in that front matter, as
// a script declares its permissions in its header, and Tranquil makes each workbook from it
// without changing it.
//
// What may be declared and what may be answered are tables of rules, each a check and what to
// say when it finds something wrong. Making a workbook's text is then: fill the tokens, and edit
// the front matter as a YAML document, which keeps the author's comments and layout.
import { workbookName } from "tranquil-automations/deno/workbook-file.ts";
import { parseDocument, visit } from "yaml";
import type {
  Answered,
  BuiltInToken,
  DeclaredInput,
  Doc,
  KnownKey,
  OriginKey,
  Rule,
  Stamped,
  Template,
  TemplateInput,
  TemplateKey,
  TemplateOrigin,
} from "../types/format.ts";
import { cleanText, eol, withEol } from "./blocks.ts";
import { parseDoc } from "./doc.ts";
import { frontMatterNode, isRecord, isTemplate, isText, known, textOf } from "./front-matter.ts";

// An input's id is a front-matter key and a token, so it starts with a letter and is kebab-case.
const INPUT_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
// The keys only a template has, each once: the compiler rejects a missing or an extra one.
const TEMPLATE_KEYS: Record<TemplateKey, true> = { template: true, name: true, folder: true, inputs: true };
// Every key and token Tranquil uses itself, which no input may take. Each once, as above.
const TAKEN: Record<KnownKey | BuiltInToken, true> = {
  ...TEMPLATE_KEYS,
  from: true,
  "from-hash": true,
  rules: true,
  "output-limit": true,
  date: true,
  time: true,
};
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

/**
 * One item of `inputs:` as an input, or what is wrong with how it is written. This is where the
 * front matter's untyped values become a TemplateInput.
 */
function readInput(item: unknown, n: number): TemplateInput | string {
  if (!isRecord(item)) return `input ${n + 1} must start with "- id:"`;
  const id = textOf(item.id);
  const label = textOf(item.label);
  if (!id || !label) return `input ${n + 1} needs an id and a label`;
  const choices = Array.isArray(item.choices) ? item.choices.map(textOf).filter(isText) : [];
  if (item.choices !== undefined && !choices.length) return `${label}: choices must be a list, as in "choices: [low, high]"`;
  return { id, label, required: item.required === true, default: textOf(item.default) ?? "", choices };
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
  return { name: textOf(known(frontMatter, "name")), folder: textOf(known(frontMatter, "folder")), inputs, problems };
}

const two = (n: number) => String(n).padStart(2, "0");

/** A file name from text a person typed: no path separators, colons, control characters or leading dots. */
function cleanName(text: string): string {
  // deno-lint-ignore no-control-regex -- dropping control characters is the point
  return workbookName(text.replace(/[/\\:\u0000-\u001f\u007f]/g, "-")).trim().replace(/^\.+/, "");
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
  const node = frontMatterNode(doc.tree);
  if (!template || node?.position?.end.offset === undefined) {
    return { ok: false, reason: "This workbook isn't a template: its front matter has no \"template: true\"." };
  }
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

  // The front matter, edited as a document: what only a template has goes, tokens are filled in
  // the values that stay, and the workbook's own keys are set. The library quotes each value as
  // it needs, so an answer such as "true" or "a: b" reads back as the text it is.
  const front = parseDocument(node.value);
  for (const key of Object.keys(TEMPLATE_KEYS)) front.delete(key);
  visit(front, {
    Scalar(place, scalar) {
      if (place !== "key" && isText(scalar.value)) scalar.value = fill(scalar.value);
    },
  });
  const origin: Record<OriginKey, string> = { from: from.path, "from-hash": from.hash };
  for (const [key, value] of Object.entries({ ...origin, ...given })) front.set(key, value);
  const head = withEol(`---\n${front.toString({ lineWidth: 0 })}---`, eol(templateText));
  const text = head + fill(templateText.slice(node.position.end.offset));

  const base = workbookName(from.path.split("/").pop() ?? "");
  const name = cleanName(template.name ? fill(template.name) : `${base}-${builtIn.date}`);
  if (!name) return { ok: false, reason: "The template's name: gives an empty file name." };
  return { ok: true, text, name, answers: given };
}
