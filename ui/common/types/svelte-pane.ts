// The shapes of the shared pane adapter (../pane-item.js) and mount (../mount.js) that name
// Svelte's own types. Types only. Kept apart from ./pane.ts, which core.ts passes on to code that
// Deno checks without Svelte.
import type { Component } from "svelte";
import type { Disposable, PaneLocation, ThemeMode } from "./pane.ts";

/** A Svelte component mounted in a shadow root: what it exports, its theme switch, and its end. */
export interface Mounted<Exports> {
  component: Exports;
  /** Sets dark or light, for Tailwind's `dark:` variant and the browser's own controls. */
  setMode(mode: ThemeMode): void;
  destroy(): void;
}

/** What the adapter adds to every pane component's props. */
export interface PaneProps {
  /** Sets the tab's title. */
  setTitle(title: string): void;
}

/** What a pane's component may export for the adapter to call. */
export type PaneExports = {
  /** What to save with the pane, such as its scroll position. */
  serialize?(): Record<string, unknown>;
};

/** What a feature gives the adapter to make its pane. */
export interface PaneOptions<Props extends Record<string, unknown>> {
  component: Component<Props & PaneProps, PaneExports>;
  props: Props;
  /** The built stylesheet. */
  css: string;
  themeMode(): ThemeMode;
  /** Calls `fn` when the app's active themes change. */
  onThemeChange(fn: () => void): Disposable;
  /** A class for the pane's element. */
  className?: string;
  uri: string;
  title: string;
  iconName: string;
  allowedLocations: PaneLocation[];
  /** Builds the saved state, with its deserializer, from what the component's own `serialize()` gave. */
  serialize?(saved: Record<string, unknown>): Record<string, unknown>;
  /** Elements drawn outside the shadow root, by the slot name the component shows each in. */
  slots?: Record<string, HTMLElement>;
  /** Runs when the pane closes. */
  onDestroy?(): void;
}
