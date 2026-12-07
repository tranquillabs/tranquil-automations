<script>
  // A step: its script, what the script may do, its source, Run, and Ask about this step. What it
  // draws follows the step's state (StepState in types/service.ts): a refused step says why and
  // nothing else, and the source starts open when the step is new or its script changed since it
  // ran. Run is offered when the run machine allows it from the step's phase (run-machine.ts) and
  // no editor holds unsaved changes to the workbook. A step that uses the browser (`pages`) also
  // has a button for each page it can open to the workbook's right, and offers Run only while
  // the page showing there is one it may act on; otherwise it says what to do. A template's step
  // shows its script, permissions and source, and has nothing to click: it never runs.
  //
  // While the step runs, the card also shows what its run asks the person (the permissions
  // prompt, a script's ui.confirm) and tells them (ui.notify), where any other run uses toasts.
  // A question is a row of its own, below the header: never where Run is, so a double-click on
  // Run can't land on a yes. All of it is drawn as text, whatever a script or a page put in it.
  import { can } from "./run-machine.ts";

  let { run, locked, isOpen, setOpen, onRun, onOpenPage, onAnswer, onAsk } = $props();
  const state = $derived(run.state);
  const phase = $derived(state.kind === "running" ? state.phase : "idle");
  const pages = $derived(state.kind === "refused" ? undefined : state.script.pages);
  const sourceKey = $derived(`${run.key}:source`);
  const RUN_LABELS = { idle: "Run", starting: "Starting…", running: "Running…", writing: "Running…" };
  // Whole class names, so the stylesheet build finds them.
  const NOTICE_TONES = {
    info: "text-surface-700-300",
    success: "text-success-700-300",
    warning: "text-warning-700-300",
    error: "text-error-700-300",
  };
</script>

<div class="card my-3 border p-3 {state.kind === 'refused' ? 'preset-tonal-error border-error-500' : 'border-surface-200-800'}">
  <div class="flex flex-wrap items-center gap-2">
    <span class="font-mono text-sm">{run.path ?? "(no script)"}</span>
    {#if state.kind !== "refused"}
      <span class="badge {state.script.grants.error ? 'preset-tonal-error' : 'preset-filled-surface-200-800'}" title={state.script.grants.detail}>
        {state.script.grants.summary}
      </span>
      {#if state.kind === "changed"}
        <span class="badge preset-tonal-warning">script changed since this run</span>
      {/if}
      {#if state.kind !== "template"}
      <span class="ml-auto flex gap-2">
        <button type="button" class="btn btn-sm preset-tonal-surface" onclick={() => onAsk(run.id)}>Ask about this step</button>
        <button type="button" class="btn btn-sm preset-filled-primary-500" disabled={locked || !can(phase, "run") || !!pages?.blocked} onclick={() => onRun(run.id)}>
          {RUN_LABELS[phase]}
        </button>
      </span>
      {/if}
    {/if}
  </div>
  {#if pages}
    {#if pages.open.length}
      <div class="mt-2 flex flex-wrap items-center gap-2">
        {#each pages.open as page, index}
          <button type="button" class="btn btn-sm preset-tonal-surface" onclick={() => onOpenPage(run.id, index)}>{page.label}</button>
        {/each}
      </div>
    {/if}
    {#if pages.blocked && phase === "idle"}
      <p class="text-surface-700-300 mt-1 text-sm">{pages.blocked}</p>
    {/if}
  {/if}
  {#each run.prompts as prompt (prompt.number)}
    <div class="card preset-tonal-warning mt-2 p-3" data-prompt={prompt.number}>
      <p class="font-semibold">{prompt.title}</p>
      <p class="mt-1 whitespace-pre-wrap">{prompt.detail}</p>
      <div class="mt-2 flex gap-2">
        <button type="button" class="btn btn-sm preset-filled-primary-500" onclick={() => onAnswer(run.id, prompt.number, true)}>{prompt.yes}</button>
        <button type="button" class="btn btn-sm preset-tonal-surface" onclick={() => onAnswer(run.id, prompt.number, false)}>{prompt.no}</button>
      </div>
    </div>
  {/each}
  {#each run.notices as notice}
    <p class="mt-1 text-sm whitespace-pre-wrap {NOTICE_TONES[notice.level]}" data-notice={notice.level}>{notice.message}</p>
  {/each}
  {#if state.kind === "refused"}
    <p class="mt-2">{state.reason}</p>
  {:else}
    <details
      class="mt-2"
      open={isOpen(sourceKey, state.kind === "new" || state.kind === "changed")}
      ontoggle={(e) => setOpen(sourceKey, e.currentTarget.open)}
    >
      <summary class="text-surface-700-300 cursor-pointer">source</summary>
      <pre><code>{state.script.source}</code></pre>
    </details>
  {/if}
</div>
