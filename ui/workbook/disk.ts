// Every read and write a workbook makes goes through here, so each one gets the same checks. No
// Pulsar: the caller passes the project root, which keeps this testable.
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WORKBOOK_SUFFIX } from "tranquil-automations/deno/workbook-file.ts";
import { isTemplate, parseDoc, stampWorkbook, templateOf } from "./format/index.ts";
import type { CappedRead, Created, Resolved, Written } from "./types/disk.ts";

export const READ_CAP = 64 * 1024;
// Folders a search for templates never enters.
const SKIPPED_FOLDERS: readonly string[] = ["node_modules", ".git"];

/** A file's hash as a workbook records it: the first 16 hex characters of its text's SHA-256. */
export const hashOf = (text: string): string => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

/** What went wrong, in words: an error's message, or whatever was thrown. */
export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const codeOf = (
  e: unknown,
) => (typeof e === "object" && e !== null && "code" in e ? String(e.code) : undefined);

// realpath of a path that may not exist yet: resolve its nearest existing ancestor, then re-add
// the missing part. A symlink anywhere above the file is followed, so it can't lead outside.
function realish(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return p;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

function inside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolves a path a workbook names (a run block's script, a file block, a relative link) against
 * the workbook's folder, and keeps it inside `root` (the project that holds the workbook). `ext`,
 * when given, is the extension it must have.
 */
export function resolveInProject(
  root: string,
  docPath: string,
  rel: string | null | undefined,
  opts: { ext?: string } = {},
): Resolved {
  const name = String(rel || "").trim();
  if (!name) return { ok: false, reason: "no path given" };
  if (path.isAbsolute(name) || name.startsWith("~")) {
    return { ok: false, reason: `"${name}" must be relative to the workbook` };
  }
  if (opts.ext && !name.endsWith(opts.ext)) return { ok: false, reason: `"${name}" must end in ${opts.ext}` };
  const abs = path.resolve(path.dirname(docPath), name);
  if (!inside(realish(root), realish(abs))) {
    return { ok: false, reason: `"${name}" is outside this project` };
  }
  return { ok: true, abs };
}

/** Reads a text file, cut at `cap` bytes. */
export function readCapped(abs: string, cap = READ_CAP): CappedRead {
  let fd: number | undefined;
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return { ok: false, missing: false, reason: "not a file" };
    fd = fs.openSync(abs, "r");
    const size = Math.min(stat.size, cap);
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, 0);
    return { ok: true, text: buf.toString("utf8"), truncated: stat.size > cap, mtimeMs: stat.mtimeMs };
  } catch (e) {
    if (codeOf(e) === "ENOENT") return { ok: false, missing: true, reason: "not written yet" };
    return { ok: false, missing: false, reason: messageOf(e) };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Applies `edit` to a workbook safely. `edit` takes the file's text and returns the new text, or
 * null to leave it alone. The new text goes to a temporary file beside the workbook, which is
 * renamed over it only if nothing else wrote the workbook in between; otherwise it reads again and
 * retries, up to three times. A symlinked workbook is written through to the file it points to,
 * and the file keeps its permissions.
 */
export function writeDoc(filePath: string, edit: (text: string) => string | null): Written {
  // The file a symlinked workbook points to, so the rename replaces the file, not the link. Only
  // the workbook's own links are followed; a renamed file lands in the same folder either way.
  let real = filePath;
  try {
    for (let hops = 0; hops < 8 && fs.lstatSync(real).isSymbolicLink(); hops++) {
      real = path.resolve(path.dirname(real), fs.readlinkSync(real));
    }
  } catch (e) {
    return { ok: false, reason: messageOf(e) };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    let before: string;
    try {
      before = fs.readFileSync(real, "utf8");
    } catch (e) {
      return { ok: false, reason: messageOf(e) };
    }
    const next = edit(before);
    if (next === null || next === before) return { ok: true, changed: false };
    const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmp, next, { mode: fs.statSync(real).mode & 0o777, flag: "wx" });
      if (fs.readFileSync(real, "utf8") !== before) {
        fs.rmSync(tmp, { force: true });
        continue;
      }
      fs.renameSync(tmp, real);
      return { ok: true, changed: true };
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      return { ok: false, reason: messageOf(e) };
    }
  }
  return { ok: false, reason: "the workbook kept changing while Tranquil was writing to it; try again" };
}

// A name as a disk that ignores case and accent forms compares it (macOS's default does).
const sameOnDisk = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * The first of `name`, `name-2`, `name-3` and so on that nothing in a folder has, as a workbook
 * file or as a data folder. `entries` is the folder's contents, read once: the candidates are
 * checked against that list, not the disk, and one of the first `entries.length + 1` is free.
 */
export function freeName(name: string, entries: readonly string[]): string {
  const taken = new Set(entries.map(sameOnDisk));
  const free = (candidate: string) =>
    !taken.has(sameOnDisk(candidate + WORKBOOK_SUFFIX)) && !taken.has(sameOnDisk(candidate));
  let candidate = name;
  for (let n = 2; !free(candidate); n++) candidate = `${name}-${n}`;
  return candidate;
}

/**
 * Makes a workbook from the template at `templatePath` and the answers to its inputs: the file,
 * under a name nothing has yet, its data folder beside it, and the answers in the folder's
 * `inputs.json`, where a script reads them without parsing Markdown. It goes in the template's
 * `folder:`, kept inside `root` like every other path, or beside the template. The template is
 * only read.
 */
export function createWorkbook(
  root: string,
  templatePath: string,
  answers: Readonly<Record<string, string | undefined>>,
  now: Date,
): Created {
  let text: string;
  try {
    text = fs.readFileSync(templatePath, "utf8");
  } catch (e) {
    return { ok: false, reason: `Can't read the template: ${messageOf(e)}` };
  }
  const folder = templateOf(parseDoc(text))?.folder;
  const target = folder ? resolveInProject(root, templatePath, folder) : null;
  if (target && !target.ok) return { ok: false, reason: `The template's folder: ${target.reason}.` };
  const dir = target ? target.abs : path.dirname(templatePath);
  const from = { path: path.relative(dir, templatePath).split(path.sep).join("/"), hash: hashOf(text) };
  const stamped = stampWorkbook(text, answers, now, from);
  if (!stamped.ok) return stamped;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const name = freeName(stamped.name, fs.readdirSync(dir));
    const file = path.join(dir, name + WORKBOOK_SUFFIX);
    const data = path.join(dir, name);
    fs.writeFileSync(file, stamped.text, { flag: "wx" }); // never over a file made since the folder was read
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, "inputs.json"), JSON.stringify(stamped.answers, null, 2) + "\n");
    return { ok: true, path: file };
  } catch (e) {
    return { ok: false, reason: `Couldn't make the workbook: ${messageOf(e)}` };
  }
}

// A link is neither a directory nor a file here, so a search can't loop or leave the project.
const isSearched = (entry: fs.Dirent) => entry.isDirectory() && !SKIPPED_FOLDERS.includes(entry.name);
const isWorkbook = (entry: fs.Dirent) => entry.isFile() && entry.name.endsWith(WORKBOOK_SUFFIX);

/** Every workbook in `dir` and the folders under it. A folder that can't be read has none. */
async function workbooksIn(dir: string): Promise<string[]> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
  const pathOf = (entry: fs.Dirent) => path.join(dir, entry.name);
  const deeper = await Promise.all(entries.filter(isSearched).map(pathOf).map(workbooksIn));
  return [...entries.filter(isWorkbook).map(pathOf), ...deeper.flat()];
}

/** Whether the workbook at `file` is a template. One that can't be read isn't. */
async function isTemplateFile(file: string): Promise<boolean> {
  const text = await fs.promises.readFile(file, "utf8").catch(() => "");
  return isTemplate(parseDoc(text));
}

/** The templates under `roots` (a project's folders), sorted. */
export async function findTemplates(roots: readonly string[]): Promise<string[]> {
  const found = await Promise.all(roots.map(workbooksIn));
  const workbooks = [...new Set(found.flat())]; // once each, when one root is inside another
  const checks = await Promise.all(workbooks.map(isTemplateFile));
  return workbooks.filter((_, i) => checks[i]).sort();
}
