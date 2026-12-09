// The workbook file format (ui/workbook/format/, ADR-0030, ADR-0033): what is read from a
// workbook's parsed tree, the edits Tranquil makes, and templates.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";
import type { BlockKind } from "tranquil-automations/ui/workbook/types/format.ts";
import {
  BLOCK_KINDS,
  DEFAULT_OUTPUT_LIMIT,
  blockText,
  capOutput,
  insertMessage,
  isTemplate,
  parseDoc,
  setOutput,
  stampWorkbook,
  templateOf,
  toggleTask,
} from "tranquil-automations/ui/workbook/format/index.ts";

import { WORKBOOK_SUFFIX, workbookName } from "tranquil-automations/deno/workbook-file.ts";

const fence = "```";

Deno.test("BLOCK_KINDS lists exactly the kinds the BlockKind type names", () => {
  // Every kind once: the compiler rejects a missing or an extra one.
  const kinds: Record<BlockKind, true> = { run: true, file: true, output: true, message: true, reply: true };
  assertEquals([...BLOCK_KINDS].sort(), Object.keys(kinds).sort());
});

Deno.test("front matter: scalars, flow and block lists, and lists of one-level maps", () => {
  const doc = parseDoc(`---
template: true
name: "{{date}}-{{customer}}"
urls: [https://a.example/form, "https://b.example/x"]
tags:
  - one
  - two
inputs:
  - id: customer
    label: Customer name
    required: true
  - id: url
    default: focused-tab
---
# Hello
`);
  assertEquals(doc.frontMatter, {
    template: true,
    name: "{{date}}-{{customer}}",
    urls: ["https://a.example/form", "https://b.example/x"],
    tags: ["one", "two"],
    inputs: [
      { id: "customer", label: "Customer name", required: true },
      { id: "url", default: "focused-tab" },
    ],
  });
  assertEquals(doc.title, "Hello");
  assertEquals(doc.warnings, []);
});

Deno.test("a workbook without front matter, and front matter with no closing line", () => {
  assertEquals(parseDoc("# Just text\n").frontMatter, {});
  const doc = parseDoc("---\nurls: []\n# no close\n");
  assertEquals(doc.frontMatter, {});
  assert(doc.warnings.some((w) => w.includes("no closing")));
});

Deno.test("only column-0 fences of a known kind are workbook blocks", () => {
  const doc = parseDoc(`# Steps

${fence}run read-form
read-form.ts
${fence}

  ${fence}run indented
  nope.ts
  ${fence}

> ${fence}run quoted
> nope.ts
> ${fence}

${fence}ts
// an ordinary code block
${fence}

${fence}file
data/plan.json
${fence}
`);
  assertEquals(doc.blocks.map((b) => [b.kind, b.id]), [["run", "read-form"], ["file", undefined]]);
  assertEquals(doc.blocks[0].path, "read-form.ts");
  assertEquals(doc.blocks[0].stepOk, true);
  assertEquals(doc.blocks[1].path, "data/plan.json");
});

Deno.test("a fence inside an ordinary code block doesn't start a workbook block", () => {
  const doc = parseDoc(`${fence}${fence}markdown
${fence}run inner
inner.ts
${fence}
${fence}${fence}
`);
  assertEquals(doc.blocks, []);
});

Deno.test("block info strings carry the kind, the id and key=value attributes", () => {
  const doc = parseDoc(`${fence}output read-form sig=abc123
read-form.ts · ok
${fence}
${fence}message at=2026-11-02T10:00:00Z sig=def
hello
${fence}
${fence}reply at=2026-11-02T10:01:00Z
Done.
${fence}
`);
  assertEquals(doc.blocks.map((b) => [b.kind, b.id, b.attrs]), [
    ["output", "read-form", { sig: "abc123" }],
    ["message", undefined, { at: "2026-11-02T10:00:00Z", sig: "def" }],
    ["reply", undefined, { at: "2026-11-02T10:01:00Z" }],
  ]);
  assertEquals(doc.blocks[2].body, "Done.");
});

Deno.test("step ids are required, kebab-case and unique; a run holds exactly one path", () => {
  const doc = parseDoc(`${fence}run
a.ts
${fence}
${fence}run Read_Form
b.ts
${fence}
${fence}run fill
c.ts
${fence}
${fence}run fill
d.ts
${fence}
${fence}run two
e.ts
f.ts
${fence}
`);
  assertEquals(doc.blocks.map((b) => b.stepOk), [false, false, true, false, false]);
  assertEquals(doc.warnings.length, 4);
  assertStringIncludes(doc.warnings.join("\n"), "has no step id");
  assertStringIncludes(doc.warnings.join("\n"), "kebab-case");
  assertStringIncludes(doc.warnings.join("\n"), "already used");
  assertStringIncludes(doc.warnings.join("\n"), "exactly one path");
});

Deno.test("an unclosed workbook block runs to the end and is reported", () => {
  const text = `${fence}run read-form\nread-form.ts\n`;
  const doc = parseDoc(text);
  assertEquals(doc.blocks[0].end, text.length);
  assert(doc.warnings.some((w) => w.includes("no closing fence")));
});

Deno.test("task-list items are found outside code, with the offset of their check character", () => {
  const text = `- [ ] one\n- [x] two\n> - [ ] quoted\n1. [X] numbered\n${fence}\n- [ ] in code\n${fence}\n`;
  const doc = parseDoc(text);
  assertEquals(doc.tasks.map((t) => t.checked), [false, true, false, true]);
  for (const t of doc.tasks) assert(text[t.offset] === " " || text[t.offset].toLowerCase() === "x");
});

Deno.test("CRLF line endings parse the same", () => {
  const doc = parseDoc(`---\r\nurls: [https://a.example]\r\n---\r\n${fence}run go\r\ngo.ts\r\n${fence}\r\n`);
  assertEquals(doc.frontMatter, { urls: ["https://a.example"] });
  assertEquals(doc.blocks[0].path, "go.ts");
});

Deno.test("front matter is YAML: numbers, quoted text, multi-line values and comments", () => {
  const doc = parseDoc(`---
# who this is for
rules: ~/.tranquil/llm/workbooks.md   # the guide
count: 3
quoted: "a: b"
long: >
  one
  two
nested:
  deep:
    - 1
---
# T
`);
  assertEquals(doc.frontMatter, {
    rules: "~/.tranquil/llm/workbooks.md",
    count: 3,
    quoted: "a: b",
    long: "one two\n",
    nested: { deep: [1] },
  });
  assertEquals(doc.warnings, []);
});

Deno.test("a mistake in the front matter is reported with its line in the file, and nothing is read from it", () => {
  const doc = parseDoc("---\nrules: x\nlist: [unclosed\n---\n# T\n");
  assertEquals(doc.frontMatter, {});
  assertEquals(doc.warnings.length, 1);
  assertStringIncludes(doc.warnings[0], "front matter, line 3:");
  assertEquals(doc.title, "T", "the rest of the workbook still reads");

  const list = parseDoc("---\n- a\n- b\n---\n");
  assertEquals([list.frontMatter, list.warnings], [{}, ['front matter: must be "key: value" lines']]);
  assertEquals(parseDoc("---\n---\n# T\n").warnings, [], "an empty one is fine");
});

Deno.test("a workbook sets how much of an output it keeps with output-limit, or takes the default", () => {
  const limitOf = (frontMatter: string) => {
    const doc = parseDoc(`---\n${frontMatter}\n---\n# T\n`);
    return [doc.outputLimit, doc.warnings];
  };
  assertEquals(parseDoc("# T\n").outputLimit, DEFAULT_OUTPUT_LIMIT);
  assertEquals(limitOf("rules: x"), [DEFAULT_OUTPUT_LIMIT, []]);
  assertEquals(limitOf("output-limit: 2000"), [2000, []]);
  for (const wrong of ["lots", "0", "-5", "1.5", '"2000"']) {
    const [limit, warnings] = limitOf(`output-limit: ${wrong}`);
    assertEquals(limit, DEFAULT_OUTPUT_LIMIT, wrong);
    assertEquals(warnings, [`output-limit: must be a whole number of characters above zero. Using ${DEFAULT_OUTPUT_LIMIT}.`], wrong);
  }
});

Deno.test("a fence inside an HTML block is that block's text, not a workbook block", () => {
  const doc = parseDoc(`<div>\n${fence}run inside\ninside.ts\n${fence}\n</div>\n\n${fence}run outside\noutside.ts\n${fence}\n`);
  assertEquals(doc.blocks.map((b) => b.id), ["outside"]);
});

Deno.test("the tree is the one the view draws, and each block starts where its fence does in it", () => {
  const text = `---\nrules: x\n---\n# T\n\n${fence}run go\ngo.ts\n${fence}\n\n${fence}ts\ncode\n${fence}\n\n${fence}file\ndata.json\n${fence}\n`;
  const doc = parseDoc(text);
  assertEquals(doc.tree.children.map((node) => node.type), ["yaml", "heading", "code", "code", "code"]);
  const fences = doc.tree.children.filter((node) => node.type === "code").map((node) => node.position?.start.offset);
  assertEquals(doc.blocks.map((b) => b.start), [fences[0], fences[2]], "the ordinary code block isn't one");
  for (const b of doc.blocks) assert(text.slice(b.start, b.end).startsWith(fence) && text.slice(b.start, b.end).endsWith(fence));
});

// --- Edits Tranquil makes ---

const WORKBOOK = [
  "# Steps",
  "",
  `${fence}run read`,
  "read.ts",
  fence,
  "",
  `${fence}run fill`,
  "fill.ts",
  fence,
  "",
  "- [ ] Submitted",
  "",
].join("\n");

Deno.test("blockText fences the body longer than any backtick run in it", () => {
  const block = blockText("output", "read", { state: "ok", hash: undefined }, "a ```` b\n");
  assertEquals(block, "`````output read state=ok\na ```` b\n`````");
  assertEquals(parseDoc(block).blocks[0].body, "a ```` b", "nothing inside closes it");
});

Deno.test("capOutput keeps a quarter from the start and the rest from the end, and drops control characters", () => {
  assertEquals(capOutput("a\r\nb\u0007c\td", 16000), "a\nbc\td");
  assertEquals(capOutput("hello from a workbook step", 20), "hello\n… (6 characters cut) …\na workbook step");
  assertEquals(capOutput("abc", 1), "\n… (2 characters cut) …\nc", "even the smallest limit keeps the end");
  const long = "s".repeat(4000) + "m".repeat(10) + "e".repeat(12000);
  const capped = capOutput(long, 16000);
  assert(capped.startsWith("s".repeat(4000) + "\n… (10 characters cut) …\n"));
  assert(capped.endsWith("e".repeat(12000)));
});

Deno.test("setOutput puts an output just below its step, then replaces it in place", () => {
  const first = setOutput(WORKBOOK, "read", blockText("output", "read", { state: "ok" }, "one"));
  assert(first);
  const doc = parseDoc(first);
  assertEquals(doc.blocks.map((b) => [b.kind, b.id]), [["run", "read"], ["output", "read"], ["run", "fill"]]);
  const second = setOutput(first, "read", blockText("output", "read", { state: "failed" }, "two"));
  assert(second);
  const outputs = parseDoc(second).blocks.filter((b) => b.kind === "output");
  assertEquals(outputs.map((b) => [b.attrs.state, b.body]), [["failed", "two"]]);
  assertEquals(setOutput(WORKBOOK, "nope", "x"), null);
  // The rest of the file is as the first write left it.
  assertEquals(second.replace("state=failed\ntwo", "state=ok\none"), first);
});

Deno.test("setOutput takes out an output found elsewhere, and writes just below the step", () => {
  const stray = blockText("output", "fill", { state: "ok" }, "typed by hand");
  const ran = blockText("output", "fill", { state: "ok" }, "ran");
  // One above the step and one at the end of the file: the result is as if neither had been there.
  const out = setOutput(`${stray}\n\n${WORKBOOK}\n${stray}\n`, "fill", ran);
  assert(out);
  assertEquals(out, setOutput(WORKBOOK, "fill", ran));
  assertEquals(parseDoc(out).blocks.map((b) => [b.kind, b.id]), [["run", "read"], ["run", "fill"], ["output", "fill"]]);
});

Deno.test("edits keep a CRLF file CRLF", () => {
  const crlf = WORKBOOK.replace(/\n/g, "\r\n");
  const out = setOutput(crlf, "fill", blockText("output", "fill", {}, "line 1\nline 2"));
  assert(out);
  assert(!/[^\r]\n/.test(out), "every newline is CRLF");
  assertEquals(parseDoc(out).blocks.find((b) => b.kind === "output")?.body, "line 1\nline 2");
});

Deno.test("toggleTask flips a box, and refuses one that changed since it was drawn", () => {
  const ticked = toggleTask(WORKBOOK, 0, false);
  assert(ticked);
  assertStringIncludes(ticked, "- [x] Submitted");
  assertEquals(toggleTask(ticked, 0, false), null, "it's already ticked");
  assertStringIncludes(toggleTask(ticked, 0, true) ?? "", "- [ ] Submitted");
  assertEquals(toggleTask(WORKBOOK, 5, false), null);
});

Deno.test("insertMessage adds at the end, or after a step's output and its thread", () => {
  const msg = (text: string) => blockText("message", undefined, { at: "t" }, text);
  const atEnd = insertMessage(WORKBOOK, msg("end"));
  assertEquals(parseDoc(atEnd).blocks.at(-1)?.body, "end");

  // Before the step has run, under the step itself.
  const underRun = insertMessage(WORKBOOK, msg("first"), "read");
  assertEquals(parseDoc(underRun).blocks.map((b) => b.kind), ["run", "message", "run"]);

  // After an output, and after the thread already there, in order.
  const withOutput = setOutput(WORKBOOK, "read", blockText("output", "read", {}, "out"));
  assert(withOutput);
  const one = insertMessage(withOutput, msg("one"), "read");
  const two = insertMessage(one, msg("two"), "read");
  assertEquals(
    parseDoc(two).blocks.map((b) => (b.kind === "message" ? b.body : b.kind)),
    ["run", "output", "one", "two", "run"],
  );
  assertEquals(
    parseDoc(insertMessage(WORKBOOK, msg("x"), "nope")).blocks.at(-1)?.body,
    "x",
    "an unknown step means the end",
  );
});

Deno.test("the workbook name ending is the same where the file is opened and where it is read", () => {
  // lib/workbook-pane.js decides what opens as a workbook before this code is loaded, so it has
  // its own copy of the ending.
  const loader = Deno.readTextFileSync(new URL(import.meta.resolve("tranquil-automations/lib/workbook-pane.js")));
  assertStringIncludes(loader, `const WORKBOOK_SUFFIX = ${JSON.stringify(WORKBOOK_SUFFIX)};`);
  assertEquals([workbookName("jobs/acme.workbook.md"), workbookName("notes.md")], ["jobs/acme", "notes.md"]);
});

// --- Templates ---------------------------------------------------------------------------------

const TEMPLATE = `---
rules: ~/.tranquil/llm/workbooks.md
template: true
name: "{{date}}-{{customer}}"
inputs:
  - id: customer
    label: Customer name
    required: true
  - id: priority
    label: Priority
    choices: [low, high]
    default: high
  - id: note
    label: Note
owner: ops
---

# New customer: {{customer}}

Made on {{date}} at {{time}}. Left alone: {{unknown}} and {{ customer }}.

${fence}run read-form
scripts/{{priority}}/read-form.ts
${fence}

${fence}ts
const who = "{{customer}}";
${fence}
`;
const FROM = { path: "../templates/new-customer.workbook.md", hash: "0123456789abcdef" };
const NOW = new Date(2026, 11, 6, 9, 5); // local time, as the tokens are

Deno.test("templateOf reads what a template declares, and is null for any other workbook", () => {
  assertEquals(templateOf(parseDoc("# Plain\n")), null);
  assertEquals(isTemplate(parseDoc(TEMPLATE)), true);
  assertEquals(templateOf(parseDoc(TEMPLATE)), {
    name: "{{date}}-{{customer}}",
    folder: null,
    inputs: [
      { id: "customer", label: "Customer name", required: true, default: "", choices: [] },
      { id: "priority", label: "Priority", required: false, default: "high", choices: ["low", "high"] },
      { id: "note", label: "Note", required: false, default: "", choices: [] },
    ],
    problems: [],
  });
});

Deno.test("templateOf says what is wrong with a template's inputs", () => {
  const problemsOf = (inputs: string) =>
    templateOf(parseDoc(`---\ntemplate: true\nowner: ops\n${inputs}\n---\n`))?.problems.join(" | ") ?? "";
  assertStringIncludes(problemsOf("inputs: [a, b]"), 'input 1 must start with "- id:"');
  assertStringIncludes(problemsOf("inputs:\n  - id: customer"), "input 1 needs an id and a label");
  assertStringIncludes(problemsOf("inputs:\n  - id: Customer Name\n    label: C"), "must be kebab-case");
  assertStringIncludes(problemsOf("inputs:\n  - id: date\n    label: D"), "a name Tranquil uses itself");
  assertStringIncludes(problemsOf("inputs:\n  - id: owner\n    label: O"), "already a key in this front matter");
  assertStringIncludes(problemsOf("inputs:\n  - id: a\n    label: A\n  - id: a\n    label: B"), '"a" is used twice');
  assertStringIncludes(problemsOf("inputs:\n  - id: a\n    label: A\n    choices: low"), "A: choices must be a list");
  assertStringIncludes(
    problemsOf("inputs:\n  - id: a\n    label: A\n    choices: [x, y]\n    default: z"),
    `A: its default, "z", isn't one of its choices`,
  );
});

Deno.test("stampWorkbook fills the tokens everywhere, once, and leaves any other braces alone", () => {
  const made = stampWorkbook(TEMPLATE, { customer: "Acme {{date}}", priority: "low", note: "" }, NOW, FROM);
  assert(made.ok);
  assertStringIncludes(made.text, "# New customer: Acme {{date}}\n", "an answer holding a token stays as typed");
  assertStringIncludes(made.text, "Made on 2026-12-06 at 09:05. Left alone: {{unknown}} and {{ customer }}.");
  assertStringIncludes(made.text, "scripts/low/read-form.ts", "inside a run block");
  assertStringIncludes(made.text, 'const who = "Acme {{date}}";', "inside any other fence");
});

Deno.test("stampWorkbook's front matter drops what only a template has, and adds where it came from and the answers", () => {
  const made = stampWorkbook(TEMPLATE, { customer: "true", note: "[a, b]" }, NOW, FROM);
  assert(made.ok);
  const doc = parseDoc(made.text);
  assertEquals(doc.frontMatter, {
    rules: "~/.tranquil/llm/workbooks.md",
    owner: "ops",
    from: FROM.path,
    "from-hash": FROM.hash,
    customer: "true", // text, not the boolean
    priority: "high", // left out, so its default
    note: "[a, b]", // text, not a list
  });
  assertEquals(doc.warnings, []);
  assertEquals(isTemplate(doc), false);
  assertEquals(made.answers, { customer: "true", priority: "high", note: "[a, b]" });
  assertEquals(doc.blocks.map((b) => [b.kind, b.id]), [["run", "read-form"]], "the steps are as they were");
});

Deno.test("stampWorkbook names the file from name:, cleaned, or after the template and the date", () => {
  const nameOf = (text: string, customer: string) => {
    const made = stampWorkbook(text, { customer }, NOW, FROM);
    return made.ok ? made.name : made.reason;
  };
  assertEquals(nameOf(TEMPLATE, "Acme Ltd"), "2026-12-06-Acme Ltd");
  assertEquals(nameOf(TEMPLATE, "a/b\\c:d"), "2026-12-06-a-b-c-d", "nothing that could leave the folder");
  assertEquals(nameOf(TEMPLATE.replace('name: "{{date}}-{{customer}}"', 'name: "{{customer}} {{time}}.workbook.md"'), "Acme"), "Acme 09-05");
  assertEquals(nameOf(TEMPLATE.replace('name: "{{date}}-{{customer}}"\n', ""), "Acme"), "new-customer-2026-12-06");
  assertEquals(nameOf(TEMPLATE.replace('name: "{{date}}-{{customer}}"', 'name: "{{note}}"'), "Acme"), "The template's name: gives an empty file name.");
});

Deno.test("stampWorkbook refuses answers the template doesn't allow, a broken template, and a plain workbook", () => {
  const reasonOf = (text: string, answers: Record<string, string>) => {
    const made = stampWorkbook(text, answers, NOW, FROM);
    return made.ok ? "made" : made.reason;
  };
  assertEquals(reasonOf(TEMPLATE, { customer: "  " }), "Customer name is required.");
  assertEquals(reasonOf(TEMPLATE, { customer: "Acme", priority: "urgent" }), "Priority must be one of: low, high.");
  assertEquals(reasonOf(TEMPLATE, { customer: "Acme\n```run x" }), "Customer name can't hold a line break.");
  assertEquals(reasonOf(TEMPLATE.replace("id: priority", "id: time"), { customer: "Acme" }), 'The template has a problem: input id "time" is a name Tranquil uses itself.');
  assertStringIncludes(reasonOf("# Plain\n", {}), "isn't a template");
});

Deno.test("stampWorkbook keeps a CRLF template CRLF", () => {
  const made = stampWorkbook(TEMPLATE.replace(/\n/g, "\r\n"), { customer: "Acme" }, NOW, FROM);
  assert(made.ok);
  assertEquals(made.text.replace(/\r\n/g, "").includes("\n"), false, "no bare LF");
  assertEquals(parseDoc(made.text).frontMatter.customer, "Acme");
});

Deno.test("stampWorkbook keeps the author's comments, and fills tokens in the values that stay", () => {
  const template = TEMPLATE
    .replace("rules: ~/.tranquil/llm/workbooks.md", "# kept as written\nrules: ~/.tranquil/llm/workbooks.md  # the guide")
    .replace("owner: ops", 'owner: ops\nsubject: "For {{customer}}, {{unknown}}"');
  const made = stampWorkbook(template, { customer: 'Acme "Ltd": yes' }, NOW, FROM);
  assert(made.ok);
  assertStringIncludes(made.text, "# kept as written\nrules: ~/.tranquil/llm/workbooks.md # the guide\n");
  const doc = parseDoc(made.text);
  assertEquals(doc.warnings, []);
  assertEquals(doc.frontMatter.subject, 'For Acme "Ltd": yes, {{unknown}}', "quoted as it needs, and read back whole");
  assertEquals(doc.frontMatter.customer, 'Acme "Ltd": yes');
});

Deno.test("a template whose inputs give numbers and booleans reads them as the words a form shows", () => {
  const doc = parseDoc("---\ntemplate: true\ninputs:\n  - id: seats\n    label: Seats\n    choices: [1, 2, 5]\n    default: 2\n---\n");
  assertEquals(templateOf(doc)?.inputs, [{ id: "seats", label: "Seats", required: false, default: "2", choices: ["1", "2", "5"] }]);
  assertEquals(templateOf(doc)?.problems, []);
});
