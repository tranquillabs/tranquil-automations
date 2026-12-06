// What deno/mod.ts's `ui` shares with the host. Types only.

/** How much a `ui.notify` message matters. The host shows each level in its own tone. */
export type NoticeLevel = "info" | "success" | "warning" | "error";
