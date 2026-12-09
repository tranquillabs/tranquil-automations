// A built stylesheet pointed at a shadow root (ui/common/host-css.ts).
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";
import { hostCss } from "tranquil-automations/ui/common/host-css.ts";

/** Text with every run of whitespace as one space, so a test doesn't depend on layout. */
const flat = (css: string) => css.replace(/\s+/g, " ").trim();

Deno.test("hostCss: rules on the document root move to :host, inside a layer too", () => {
  const out = flat(hostCss(`:root, html { --a: 1; } @layer base { body { margin: 0; } .rooted { x: y; } }`));
  assertEquals(out, ":host { --a: 1; } @layer base { :host { margin: 0; } .rooted { x: y; } }");
});

Deno.test("hostCss: the starting values of Tailwind's variables apply without a test of the browser", () => {
  const out = flat(hostCss(`
    @layer properties {
      @supports ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
        *, :before, :after, ::backdrop { --tw-border-style: solid; --tw-shadow: 0 0 #0000; }
      }
    }
    @property --tw-border-style { syntax: "*"; inherits: false; initial-value: solid; }
  `));
  assertStringIncludes(out, "@layer properties { *, :before, :after, ::backdrop { --tw-border-style: solid; --tw-shadow: 0 0 #0000; } }");
  assert(!out.includes("@supports"), out);
});

Deno.test("hostCss: an @supports test anywhere else is kept", () => {
  const out = flat(hostCss(`@layer utilities { @supports (color: red) { .a { color: red; } } }`));
  assertEquals(out, "@layer utilities { @supports (color: red) { .a { color: red; } } }");
});
