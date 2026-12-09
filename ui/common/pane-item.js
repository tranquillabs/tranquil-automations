// A Pulsar pane item whose content is a Svelte component, drawn in a shadow root (mount.js). It
// holds everything Pulsar asks of a pane item, so a feature brings only its component, and
// nothing here knows about any one feature, or reaches for Pulsar itself: what it needs of the
// app is passed in. The component gets `setTitle(title)` as a prop and may export `serialize()`,
// whose result is saved with the pane. Elements Pulsar draws, such as a text editor, need the
// app's own stylesheets, so they stay outside the shadow root: pass them as `slots` and the
// component shows each with a `<slot name="…">`.

import { mountInShadow } from "./mount.js";

/** @typedef {import("./types/pane.ts").Disposable} Disposable */
/** @typedef {import("./types/pane.ts").PaneLocation} PaneLocation */
/**
 * @template Value
 * @typedef {import("./types/pane.ts").Listeners<Value>} Listeners
 */
/**
 * @template {Record<string, unknown>} Props
 * @typedef {import("./types/svelte-pane.ts").PaneOptions<Props>} PaneOptions
 */

/**
 * The listeners for one kind of event. `add` returns what Pulsar expects of a subscription.
 * @template Value
 * @returns {Listeners<Value>}
 */
function listeners() {
  /** @type {Set<(value: Value) => void>} */
  const fns = new Set();
  return {
    add(fn) {
      fns.add(fn);
      return { dispose: () => void fns.delete(fn) };
    },
    emit(value) {
      for (const fn of fns) fn(value);
    },
    clear: () => fns.clear(),
  };
}

/** @template {Record<string, unknown>} Props */
export class SveltePane {
  /**
   * `component` and `props` are what to draw; `css` is the built stylesheet; `className` goes on
   * the pane's element. `uri`, `title`, `iconName` and `allowedLocations` answer Pulsar's
   * questions, and `serialize(saved)` builds the saved state (with its `deserializer`) from what
   * the component's own `serialize()` returned. `slots` maps slot names to light-DOM elements, and
   * `onDestroy` runs when the pane closes. `themeMode()` says whether the app's theme is "light" or
   * "dark" (tranquil-browser lib/theme-mode.js), asked again whenever `onThemeChange` reports that
   * the active themes changed.
   * @param {PaneOptions<Props>} options
   */
  constructor({
    component,
    props,
    css,
    themeMode,
    onThemeChange,
    className,
    uri,
    title,
    iconName,
    allowedLocations,
    serialize,
    slots = {},
    onDestroy,
  }) {
    /** @type {Listeners<string>} */
    this.titleChanged = listeners();
    /** @type {Listeners<void>} */
    this.pendingEnded = listeners();
    /** @type {Listeners<void>} */
    this.destroyed = listeners();
    this.onDestroyed = onDestroy;
    this.uri = uri;
    this.title = title;
    this.iconName = iconName;
    this.allowedLocations = allowedLocations;
    this.serializeWith = serialize;
    this.pending = true; // Pulsar's preview-tab state, ended by the first interaction

    this.element = document.createElement("div");
    if (className) this.element.className = className;
    this.element.tabIndex = -1;
    this.element.addEventListener("mousedown", () => this.terminatePendingState(), { once: true });
    for (const [name, el] of Object.entries(slots)) {
      el.slot = name;
      this.element.append(el);
    }
    const setTitle = (/** @type {string} */ next) => this.setTitle(next);
    this.ui = mountInShadow(this.element, component, { ...props, setTitle }, css);
    this.ui.setMode(themeMode());
    this.themes = onThemeChange(() => this.ui.setMode(themeMode()));
  }

  /**
   * @param {string} title
   * @returns {void}
   */
  setTitle(title) {
    if (!title || title === this.title) return;
    this.title = title;
    this.titleChanged.emit(title);
  }

  /** @returns {string} */
  getTitle() {
    return this.title;
  }

  /**
   * @param {(title: string) => void} fn
   * @returns {Disposable}
   */
  onDidChangeTitle(fn) {
    return this.titleChanged.add(fn);
  }

  /** @returns {string} */
  getURI() {
    return this.uri;
  }

  /** @returns {string} */
  getPath() {
    return this.uri;
  }

  /** @returns {string} */
  getIconName() {
    return this.iconName;
  }

  /** @returns {PaneLocation[]} */
  getAllowedLocations() {
    return this.allowedLocations;
  }

  /** @returns {void} */
  terminatePendingState() {
    if (!this.pending) return;
    this.pending = false;
    this.pendingEnded.emit();
  }

  /**
   * @param {() => void} fn
   * @returns {Disposable}
   */
  onDidTerminatePendingState(fn) {
    return this.pendingEnded.add(fn);
  }

  /** @returns {Record<string, unknown> | undefined} what Pulsar saves with the pane */
  serialize() {
    return this.serializeWith ? this.serializeWith(this.ui.component.serialize?.() ?? {}) : undefined;
  }

  /**
   * @param {() => void} fn
   * @returns {Disposable}
   */
  onDidDestroy(fn) {
    return this.destroyed.add(fn);
  }

  /** @returns {void} */
  destroy() {
    this.themes.dispose();
    this.ui.destroy();
    this.onDestroyed?.();
    this.element.remove();
    this.destroyed.emit();
    for (const list of [this.titleChanged, this.pendingEnded, this.destroyed]) list.clear();
  }
}
