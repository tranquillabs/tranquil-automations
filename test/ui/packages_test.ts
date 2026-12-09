// The workbook UI's packages are named in two places: ui/package.json, which the bundle is built
// from, and deno.json's imports, which these tests run against. A parser at one version in the
// tests and another in the app would make the tests say nothing about the app, so the two lists
// are held together here (ADR-0033).
import { assertEquals } from "jsr:@std/assert@^1";

const read = (file: string): unknown => JSON.parse(Deno.readTextFileSync(new URL(import.meta.resolve(`tranquil-automations/${file}`))));
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const section = (file: string, key: string): Record<string, unknown> => {
  const json = read(file);
  const part = isRecord(json) ? json[key] : undefined;
  return isRecord(part) ? part : {};
};

Deno.test("every npm package the tests import is the bundle's, at the same version", () => {
  const bundle = section("ui/package.json", "devDependencies");
  const npm = Object.values(section("deno.json", "imports"))
    .filter((target): target is string => typeof target === "string" && target.startsWith("npm:"))
    .map((target) => target.slice("npm:".length));
  // `npm:@types/mdast@4.0.4` is the package `@types/mdast` at `4.0.4`: the version follows the last @.
  const fromTests = Object.fromEntries(npm.map((spec) => [spec.slice(0, spec.lastIndexOf("@")), spec.slice(spec.lastIndexOf("@") + 1)]));
  assertEquals(npm.length > 0, true, "deno.json names the packages");
  assertEquals(fromTests, Object.fromEntries(Object.keys(fromTests).map((name) => [name, bundle[name]])));
});
