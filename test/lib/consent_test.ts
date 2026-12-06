// Whether a run may go ahead (lib/consent.js): when the person is asked, and what a yes stores.
// How the question shows is the run's prompts' business (lib/run-prompts.js), so a stand-in
// answers here. The module is CommonJS and needs require, so it is loaded through createRequire;
// `atom.config` is a stand-in holding the stored approvals.
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@^1";
import { createRequire } from "node:module";
import type { ConsentModule } from "tranquil-automations/types/consent.ts";
import type { PermissionsModule } from "tranquil-automations/types/permissions.ts";
import type { Question, RunPrompts } from "tranquil-automations/types/run-prompts.ts";

const settings = new Map<string, unknown>();
Object.assign(globalThis, {
  atom: {
    config: {
      get: (key: string) => settings.get(key),
      set: (key: string, value: unknown) => void settings.set(key, value),
      unset: (key: string) => void settings.delete(key),
    },
  },
});

const require = createRequire(import.meta.url);
const lib = (file: string) => new URL(import.meta.resolve(`tranquil-automations/lib/${file}`)).pathname;
const { ensureConsent, revokeAllApprovals }: ConsentModule = require(lib("consent.js"));
const { parseHeader }: PermissionsModule = require(lib("permissions.js"));

const grantsOf = (header: string) => parseHeader(`// @permissions ${header}\n`).grants;
const SCRIPT = "/project/scripts/orders.ts"; // never read: its grants hold no page code

/** Prompts that answer every question with `reply`, and keep what was asked. */
function answering(reply: boolean) {
  const asked: Question[] = [];
  const prompts: RunPrompts = {
    ask(question) {
      asked.push(question);
      return { answer: Promise.resolve(reply), close() {} };
    },
    notify() {},
    refused() {},
    failed() {},
  };
  return { asked, prompts };
}

Deno.test("a script with no extra grants runs without a question", async () => {
  const { asked, prompts } = answering(false);
  assertEquals(await ensureConsent(SCRIPT, grantsOf("none"), prompts), true);
  assertEquals(asked, []);
});

Deno.test("a yes is stored, so the same grants aren't asked for again; changed grants are", async () => {
  revokeAllApprovals();
  const yes = answering(true);
  const grants = grantsOf("forms sites=example.com");
  assertEquals(await ensureConsent(SCRIPT, grants, yes.prompts), true);
  assertEquals(yes.asked.length, 1);
  const [question] = yes.asked;
  assertEquals([question.title, question.yes, question.no], [
    "Automation requests extra permissions",
    "Approve and Run",
    "Cancel",
  ]);
  assertStringIncludes(question.detail, "orders.ts declares:");
  assertStringIncludes(question.detail, "example.com");

  const again = answering(false);
  assertEquals(await ensureConsent(SCRIPT, grants, again.prompts), true, "approved already");
  assertEquals(again.asked, []);

  assertEquals(await ensureConsent(SCRIPT, grantsOf("forms sites=example.com,example.org"), again.prompts), false);
  assertEquals(again.asked.length, 1, "another site is a new question");
});

Deno.test("a no stores nothing, so the next run asks again", async () => {
  revokeAllApprovals();
  const no = answering(false);
  const grants = grantsOf("forms sites=example.com");
  assertEquals(await ensureConsent(SCRIPT, grants, no.prompts), false);
  assertEquals(await ensureConsent(SCRIPT, grants, no.prompts), false);
  assertEquals(no.asked.length, 2);
  assertEquals(revokeAllApprovals(), 0, "nothing was stored");
});
