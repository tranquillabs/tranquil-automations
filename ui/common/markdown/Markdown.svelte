<script>
  // Markdown drawn as Svelte elements, for text Tranquil didn't write: from web pages, an LLM, or a
  // person (ADR-0032). Raw HTML in it is shown as text, never parsed; rehype-sanitize then keeps
  // only allowed elements, attributes and link schemes; and links, images and task boxes are drawn
  // by our own components: a link never navigates the window, an image shows its alt text and
  // loads nothing, and a task box is live only when the caller says so.
  //
  // The Markdown is parsed in one place (parse.ts), and this draws the tree: `tree` when the
  // caller has already parsed the text (a workbook, which reads its blocks from the same tree),
  // or `md`, text parsed here. svelte-exmarkdown is given the tree and never parses (ADR-0033).
  //
  // `inserts` puts the caller's own component in place of the top-level element that starts at
  // each of `inserts.at`, offsets into the text; the component gets that offset's `index`.
  import Markdown from "svelte-exmarkdown";
  import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
  import { setMarkdownContext } from "./context.ts";
  import { parseMarkdown } from "./parse.ts";
  import { insertsAt, numberTasks, useTree } from "./plugins.ts";
  import ImageAlt from "./ImageAlt.svelte";
  import Link from "./Link.svelte";
  import TaskBox from "./TaskBox.svelte";

  let { md = "", tree = null, onLink = () => {}, tasks = [], onTask = null, inserts = null } = $props();

  const parsed = $derived(tree ?? parseMarkdown(md));

  setMarkdownContext({
    get onLink() {
      return onLink;
    },
    get tasks() {
      return tasks;
    },
    get onTask() {
      return onTask;
    },
  });

  const plugins = $derived([
    { remarkPlugin: [useTree, parsed] },
    { rehypePlugin: [rehypeSanitize, defaultSchema] },
    { rehypePlugin: [numberTasks] },
    ...(inserts ? [{ rehypePlugin: [insertsAt, inserts.at], renderer: { "tq-insert": inserts.component } }] : []),
    { renderer: { a: Link, img: ImageAlt, input: TaskBox } },
  ]);
</script>

<!-- The text is unused: the pipeline draws `parsed`. -->
<Markdown md="" {plugins} />
