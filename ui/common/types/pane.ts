// What the shared pane adapter (../pane-item.js) and mount (../mount.js) take and give, apart
// from the parts that name Svelte's own types (./svelte-pane.ts). Types only, with no import, so
// core.ts can pass them on to feature code and Deno tests.

/** Whether the app's theme is light or dark. */
export type ThemeMode = "light" | "dark";

/** What Pulsar expects of a subscription. */
export interface Disposable {
  dispose(): void;
}

/** Where in the window Pulsar may put a pane item. */
export type PaneLocation = "center" | "left" | "right" | "bottom";

/** The listeners for one kind of event, each called with the event's value. */
export interface Listeners<Value> {
  add(fn: (value: Value) => void): Disposable;
  emit(value: Value): void;
  clear(): void;
}
