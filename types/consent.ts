// What lib/consent.js exports, as far as its test uses it. The module is plain JavaScript, so its
// shapes are declared here for the TypeScript that loads it. Types only.
import type { Grants } from "../ui/workbook/types/service.ts";
import type { RunPrompts } from "./run-prompts.ts";

export interface ConsentModule {
  /**
   * Whether the run may go ahead. Asks through `prompts` unless the script has no extra grants
   * or its declaration matches the approval stored for its path; a yes is stored.
   */
  ensureConsent(scriptPath: string, grants: Grants, prompts: RunPrompts): Promise<boolean>;
  /** Forgets every stored approval. Returns how many there were. */
  revokeAllApprovals(): number;
}
