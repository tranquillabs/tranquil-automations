<script>
  // A step: its script, what the script may do, its source, Run, and Ask about this step. What it
  // draws follows the step's state (StepState in types/service.ts): a refused step says why and
  // nothing else, and the source starts open when the step is new or its script changed since it
  // ran. Run is offered when the run machine allows it from the step's phase (run-machine.ts) and
  // no editor holds unsaved changes to the workbook. A step that uses the browser (`pages`) also
  // has a button for each page it can open to the workbook's right, and offers Run only while
  // the page showing there is one it may act on; otherwise it says what to do.
  import { can } from "./run-machine.ts";

  let { run, locked, isOpen, setOpen, onRun, onOpenPage, onAsk } = $props();
  const state = $derived(run.state);
  const phase = $derived(state.kind === "running" ? state.phase : "idle");
  const pages = $derived(state.kind === "refused" ? undefined : state.script.pages);
  const sourceKey = $derived(`${run.key}:source`);
  const RUN_LABELS = { idle: "Run", starting: "Starting…", running: "Running…", writing: "Running…" };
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
      <span class="ml-auto flex gap-2">
        <button type="button" class="btn btn-sm preset-tonal-surface" onclick={() => onAsk(run.id)}>Ask about this step</button>
        <button type="button" class="btn btn-sm preset-filled-primary-500" disabled={locked || !can(phase, "run") || !!pages?.blocked} onclick={() => onRun(run.id)}>
          {RUN_LABELS[phase]}
        </button>
      </span>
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
