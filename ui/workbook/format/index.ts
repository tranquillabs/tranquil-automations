// The workbook file format (ADR-0030, ADR-0033): a Markdown file whose front matter holds its
// settings, and whose top-level fenced blocks of a few known kinds are its steps, outputs, data
// views and conversation. It is parsed once, into a tree, and read from that tree. Pure: no
// disk, no DOM, no Pulsar, so it's tested directly. One file per concern:
//   doc.ts           reading: the tree, and the front matter, blocks, checkboxes and title in it
//   front-matter.ts  the YAML front matter, and the keys Tranquil knows
//   blocks.ts        a block's kinds, info words and text
//   edits.ts         the edits Tranquil writes into a workbook
//   template.ts      what a template declares, and making a workbook from one
export { BLOCK_KINDS, blockBody, blockText, capOutput, STEP_ID } from "./blocks.ts";
export { parseDoc } from "./doc.ts";
export { insertMessage, setOutput, toggleTask } from "./edits.ts";
export { DEFAULT_OUTPUT_LIMIT, isTemplate, originOf } from "./front-matter.ts";
export { stampWorkbook, templateOf } from "./template.ts";
