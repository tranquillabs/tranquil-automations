// Workbook disk access (ui/workbook/disk.ts, ADR-0030): every path a workbook names stays inside
// its project, reads are capped, and writes go through a temporary file and a rename.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";
import * as disk from "tranquil-automations/ui/workbook/disk.ts";

function project() {
  const root = Deno.makeTempDirSync({ prefix: "workbook-disk-" });
  Deno.mkdirSync(`${root}/jobs`);
  Deno.mkdirSync(`${root}/apply`);
  Deno.writeTextFileSync(`${root}/apply/read.ts`, "// @permissions tabs sites=*\n");
  Deno.writeTextFileSync(`${root}/jobs/a.workbook.md`, "# A\n");
  return { root, doc: `${root}/jobs/a.workbook.md` };
}

Deno.test("a path relative to the workbook resolves inside the project, ../ included", () => {
  const { root, doc } = project();
  const r = disk.resolveInProject(root, doc, "../apply/read.ts", { ext: ".ts" });
  assert(r.ok);
  if (r.ok) assertEquals(r.abs, `${root}/apply/read.ts`);
  assert(
    disk.resolveInProject(root, doc, "a/not-yet-written.json").ok,
    "a file that doesn't exist yet is fine",
  );
});

Deno.test("absolute, home-relative and escaping paths are refused", () => {
  const { root, doc } = project();
  for (const rel of ["/etc/passwd", "~/x.ts", "../../outside.ts", ""]) {
    const r = disk.resolveInProject(root, doc, rel);
    assert(!r.ok, rel);
  }
  const r = disk.resolveInProject(root, doc, "../../outside.ts");
  if (!r.ok) assertStringIncludes(r.reason, "outside this project");
});

Deno.test("a symlink can't lead out of the project", () => {
  const { root, doc } = project();
  const outside = Deno.makeTempDirSync({ prefix: "workbook-outside-" });
  Deno.writeTextFileSync(`${outside}/evil.ts`, "// @permissions none\n");
  // Deno.symlinkSync needs unscoped read and write, so the link is made with ln (allowed by name
  // in the test task), as tranquil-test-suite's lint tests do.
  const made = new Deno.Command("ln", { args: ["-s", outside, `${root}/jobs/link`] }).outputSync();
  assert(made.success, new TextDecoder().decode(made.stderr));
  const r = disk.resolveInProject(root, doc, "link/evil.ts", { ext: ".ts" });
  assert(!r.ok);
});

Deno.test("a run path must end in .ts when asked", () => {
  const { root, doc } = project();
  const r = disk.resolveInProject(root, doc, "../apply/read.js", { ext: ".ts" });
  assert(!r.ok);
  if (!r.ok) assertStringIncludes(r.reason, "must end in .ts");
});

Deno.test("readCapped reads, cuts at the cap, and reports a missing file", () => {
  const { root } = project();
  Deno.writeTextFileSync(`${root}/big.txt`, "x".repeat(100));
  const whole = disk.readCapped(`${root}/big.txt`);
  assert(whole.ok && whole.text.length === 100 && !whole.truncated);
  const cut = disk.readCapped(`${root}/big.txt`, 10);
  assert(cut.ok && cut.text === "x".repeat(10) && cut.truncated);
  const missing = disk.readCapped(`${root}/nope.txt`);
  assert(!missing.ok && missing.missing);
});

Deno.test("writeDoc applies an edit through a temporary file, and leaves nothing behind", () => {
  const { doc } = project();
  const dir = doc.slice(0, doc.lastIndexOf("/"));
  Deno.chmodSync(doc, 0o640);
  assertEquals(disk.writeDoc(doc, (t) => t + "more\n"), { ok: true, changed: true });
  assertEquals(Deno.readTextFileSync(doc), "# A\nmore\n");
  assertEquals(Deno.statSync(doc).mode! & 0o777, 0o640, "the file keeps its permissions");
  assertEquals([...Deno.readDirSync(dir)].map((e) => e.name), ["a.workbook.md"], "no temporary file left");
  assertEquals(disk.writeDoc(doc, () => null), { ok: true, changed: false });
});

Deno.test("writeDoc reads again when someone else wrote the file during an edit", () => {
  const { doc } = project();
  let calls = 0;
  const result = disk.writeDoc(doc, (t) => {
    calls++;
    if (calls === 1) Deno.writeTextFileSync(doc, "# B\n"); // another writer, mid-edit
    return t + "mine\n";
  });
  assertEquals(result, { ok: true, changed: true });
  assertEquals(calls, 2);
  assertEquals(Deno.readTextFileSync(doc), "# B\nmine\n", "the edit applies to what's there now");
});

Deno.test("writeDoc writes a symlinked workbook through to its file", async () => {
  const { root, doc } = project();
  const link = `${root}/link.workbook.md`;
  const made = await new Deno.Command("ln", { args: ["-s", doc, link] }).output();
  assert(made.success);
  assertEquals(disk.writeDoc(link, (t) => t + "via link\n"), { ok: true, changed: true });
  assert(Deno.lstatSync(link).isSymlink, "the link is still a link");
  assertEquals(Deno.readTextFileSync(doc), "# A\nvia link\n");
});

// --- Templates ---------------------------------------------------------------------------------

const TEMPLATE = `---
template: true
name: "{{customer}}"
inputs:
  - id: customer
    label: Customer
    required: true
---

# {{customer}}
`;
const NOW = new Date(2026, 11, 6, 9, 5);

/** A project with a template in `templates/`, whose front matter also holds `extra`. */
function withTemplate(extra = "") {
  const { root } = project();
  Deno.mkdirSync(`${root}/templates`);
  const template = `${root}/templates/new-customer.workbook.md`;
  Deno.writeTextFileSync(template, TEMPLATE.replace("template: true\n", `template: true\n${extra}`));
  return { root, template };
}

Deno.test("createWorkbook writes the workbook, its data folder and inputs.json, and only reads the template", () => {
  const { root, template } = withTemplate();
  const before = Deno.readTextFileSync(template);
  const made = disk.createWorkbook(root, template, { customer: "Acme" }, NOW);
  assertEquals(made, { ok: true, path: `${root}/templates/Acme.workbook.md` });
  const text = Deno.readTextFileSync(`${root}/templates/Acme.workbook.md`);
  assertStringIncludes(text, "# Acme\n");
  assertStringIncludes(text, "from: new-customer.workbook.md\n");
  assertStringIncludes(text, `from-hash: ${disk.hashOf(before)}\n`);
  assertEquals(JSON.parse(Deno.readTextFileSync(`${root}/templates/Acme/inputs.json`)), { customer: "Acme" });
  assertEquals(Deno.readTextFileSync(template), before, "the template is as it was, byte for byte");
});

Deno.test("createWorkbook takes the first free name: the name, then -2, -3", () => {
  const { root, template } = withTemplate();
  const names = [1, 2, 3].map(() => {
    const made = disk.createWorkbook(root, template, { customer: "Acme" }, NOW);
    return made.ok ? made.path.slice(root.length) : made.reason;
  });
  assertEquals(names, ["/templates/Acme.workbook.md", "/templates/Acme-2.workbook.md", "/templates/Acme-3.workbook.md"]);
  // A data folder alone takes a name too, so a workbook never adopts a folder that isn't its own.
  Deno.mkdirSync(`${root}/templates/Beta`);
  const beta = disk.createWorkbook(root, template, { customer: "Beta" }, NOW);
  assertEquals(beta, { ok: true, path: `${root}/templates/Beta-2.workbook.md` });
});

Deno.test("freeName skips what a file or a folder has taken, whatever its case", () => {
  assertEquals(disk.freeName("Acme", []), "Acme");
  assertEquals(disk.freeName("Acme", ["Acme.workbook.md", "Acme"]), "Acme-2");
  assertEquals(disk.freeName("Acme", ["Acme"]), "Acme-2", "a data folder alone");
  assertEquals(disk.freeName("Acme", ["Acme.workbook.md", "Acme-2", "Acme-4.workbook.md"]), "Acme-3", "the first gap");
  assertEquals(disk.freeName("Acme", ["acme.WORKBOOK.md"]), "Acme-2", "a disk that ignores case would call it the same file");
  assertEquals(disk.freeName("Acme", ["Acme.md", "Acme.workbook.md.bak", "Acme-2x"]), "Acme", "other names don't count");
});

Deno.test("createWorkbook puts the workbook in the template's folder:, which must stay in the project", () => {
  const inside = withTemplate("folder: ../customers/new\n");
  const made = disk.createWorkbook(inside.root, inside.template, { customer: "Acme" }, NOW);
  assertEquals(made, { ok: true, path: `${inside.root}/customers/new/Acme.workbook.md` });
  assertStringIncludes(
    Deno.readTextFileSync(`${inside.root}/customers/new/Acme.workbook.md`),
    "from: ../../templates/new-customer.workbook.md\n",
    "the template, from where the workbook is",
  );

  const outside = withTemplate("folder: ../../elsewhere\n");
  const refused = disk.createWorkbook(outside.root, outside.template, { customer: "Acme" }, NOW);
  assert(!refused.ok);
  assertStringIncludes(refused.reason, "is outside this project");
});

Deno.test("createWorkbook passes on why the answers were refused, and makes nothing", () => {
  const { root, template } = withTemplate();
  assertEquals(disk.createWorkbook(root, template, {}, NOW), { ok: false, reason: "Customer is required." });
  assertEquals([...Deno.readDirSync(`${root}/templates`)].map((e) => e.name), ["new-customer.workbook.md"]);
});

Deno.test("findTemplates finds a project's templates, and skips plain workbooks, node_modules, .git and links", async () => {
  const { root, template } = withTemplate();
  for (const dir of ["node_modules/pkg", ".git", "deep/er"]) Deno.mkdirSync(`${root}/${dir}`, { recursive: true });
  for (const file of ["node_modules/pkg/t.workbook.md", ".git/t.workbook.md", "deep/er/t.workbook.md", "deep/notes.md"]) {
    Deno.writeTextFileSync(`${root}/${file}`, TEMPLATE);
  }
  const linked = await new Deno.Command("ln", { args: ["-s", `${root}/deep`, `${root}/link`] }).output();
  assert(linked.success);
  // jobs/a.workbook.md, from project(), is a plain workbook.
  assertEquals(await disk.findTemplates([root]), [`${root}/deep/er/t.workbook.md`, template]);
  assertEquals(await disk.findTemplates([`${root}/missing`]), []);
  // A project folder inside another one: its templates are listed once.
  assertEquals(await disk.findTemplates([root, `${root}/deep`]), [`${root}/deep/er/t.workbook.md`, template]);
});
