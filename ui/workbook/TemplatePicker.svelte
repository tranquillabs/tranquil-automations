<script>
  // Workbook: New's list of the project's templates, shown in a modal panel (lib/workbook-new.js).
  // Type to narrow it, ↑ and ↓ to move, Enter or a click to pick, Esc to leave; it also leaves
  // when focus goes anywhere else, as the command palette does.
  let { templates, onPick, onCancel } = $props();

  let filter = $state("");
  let at = $state(0); // the row Enter picks
  let field;
  const shown = $derived(
    templates.filter((template) => `${template.name} ${template.relative}`.toLowerCase().includes(filter.trim().toLowerCase())),
  );

  export function focus() {
    field.focus();
  }

  function onkeydown(event) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); // the caret stays where it is
      if (shown.length) at = (at + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
    } else if (event.key === "Enter") {
      if (shown[at]) onPick(shown[at]);
    } else if (event.key === "Escape") {
      onCancel();
    }
  }
</script>

<div onfocusout={(event) => !event.currentTarget.contains(event.relatedTarget) && onCancel()}>
  <input
    class="input"
    type="text"
    placeholder="Make a workbook from…"
    bind:this={field}
    value={filter}
    oninput={(event) => {
      filter = event.currentTarget.value;
      at = 0;
    }}
    {onkeydown}
  />
  {#if shown.length}
    <ul class="mt-2 mb-0 max-h-80 list-none overflow-y-auto p-0">
      {#each shown as template, index (template.path)}
        <li>
          <!-- mousedown is stopped so the field keeps focus, and the click arrives before any focus loss -->
          <button
            type="button"
            class="w-full rounded px-3 py-2 text-left {index === at ? 'preset-filled-primary-500' : 'hover:preset-tonal-surface'}"
            data-template-row
            onmousedown={(event) => event.preventDefault()}
            onclick={() => onPick(template)}
          >
            <span class="block font-semibold">{template.name}</span>
            <span class="block text-sm opacity-75">{template.relative}</span>
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-surface-700-300 mt-2 text-sm">No template matches.</p>
  {/if}
</div>
