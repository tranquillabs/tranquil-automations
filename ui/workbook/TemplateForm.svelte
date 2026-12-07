<script>
  // A template's New Workbook form: one field per input the template declares (a list to pick
  // from when it has choices), then the button. The service makes the workbook and opens it, or
  // says why it can't, which shows beside the button. Whether an answer is allowed is the
  // format's rule (format.ts stampWorkbook), asked on New Workbook, not repeated here.
  //
  // It is not a <form>, so nothing here can submit and navigate the window. The fields are the
  // browser's own; the shared mount lets them take keys in the shadow root (common/mount.js).
  let { template, locked, onCreate } = $props();

  // What the person typed or picked, by input id. An input they haven't touched shows the
  // template's own value, so a template edited while the form is open still fills it in.
  let answers = $state({});
  let problem = $state(null);
  let making = $state(false);
  const valueOf = (input) => answers[input.id] ?? input.value;

  async function create() {
    if (making || locked) return;
    making = true;
    problem = await onCreate(Object.fromEntries(template.inputs.map((input) => [input.id, valueOf(input)])));
    making = false;
    if (problem === null) answers = {}; // made: the form starts fresh for the next one
  }
</script>

<div class="card preset-tonal-surface mb-4 p-4" data-template>
  <p class="font-semibold">This is a template</p>
  <p class="text-surface-700-300 text-sm">New workbooks are made from it, and its steps don't run here.</p>
  {#if template.inputs.length}
    <div class="mt-3 grid gap-3">
      {#each template.inputs as input (input.id)}
        <label class="label">
          <span class="text-sm font-semibold">
            {input.label}{#if input.required}<span class="text-error-500" title="Required"> *</span>{/if}
          </span>
          {#if input.choices.length}
            <select class="select" data-input={input.id} value={valueOf(input)} onchange={(e) => (answers[input.id] = e.currentTarget.value)}>
              {#each input.choices as choice}<option value={choice}>{choice}</option>{/each}
            </select>
          {:else}
            <input
              class="input"
              type="text"
              data-input={input.id}
              value={valueOf(input)}
              oninput={(e) => (answers[input.id] = e.currentTarget.value)}
              onkeydown={(e) => e.key === "Enter" && create()}
            />
          {/if}
        </label>
      {/each}
    </div>
  {/if}
  <div class="mt-3 flex flex-wrap items-center gap-3">
    <button type="button" class="btn preset-filled-primary-500" disabled={locked || making} onclick={create}>New Workbook</button>
    {#if problem}<span class="text-error-700-300 text-sm" data-problem>{problem}</span>{/if}
  </div>
</div>
