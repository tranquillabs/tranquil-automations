// The theme file (styles/tranquil-ui-theme.less) against the built stylesheet it completes.
import { assertEquals } from "jsr:@std/assert@^1";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, root));

Deno.test("the theme sets every variable Skeleton leaves to a theme", () => {
  // Skeleton declares such a variable as itself with a default, `--x: var(--x, 1px)`. On its own
  // that is no value, so anything that uses the variable draws nothing until a theme sets it.
  const left = [...read("dist/workbook-ui.css").matchAll(/(--[\w-]+)\s*:\s*var\(\s*\1\s*[,)]/g)].map((match) => match[1]);
  const theme = read("styles/tranquil-ui-theme.less");
  const unset = [...new Set(left)].filter((name) => !new RegExp(`^\\s*${name}\\s*:`, "m").test(theme));
  assertEquals(unset, []);
  assertEquals(left.length > 0, true, "the built stylesheet has none: has Skeleton changed how it declares them?");
});
