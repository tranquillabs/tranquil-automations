// How Workbook.svelte hands its model and handlers to the blocks drawn inside the rendered
// Markdown (Block.svelte), which sit below the Markdown renderer in the component tree.
import { getContext, setContext } from "svelte";

/** @typedef {import("./types/pane.ts").WorkbookContext} WorkbookContext */

const KEY = Symbol("tranquil-workbook");

/**
 * @param {WorkbookContext} ctx
 * @returns {WorkbookContext}
 */
export const setWorkbookContext = (ctx) => setContext(KEY, ctx);
/** @returns {WorkbookContext} */
export const getWorkbookContext = () => getContext(KEY);
