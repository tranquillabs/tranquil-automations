// Mounts a Svelte component in a shadow root on `host`, with the built stylesheet adopted there.
// The app's styles don't reach in and these don't reach out: with `@scope` instead, the app's own
// `.btn` beat Skeleton's, since Tailwind's rules are in cascade layers and unlayered CSS always
// wins (ADR-0032). The host takes the `tranquil-ui` class, which styles/tranquil-ui-theme.less
// gives Skeleton's colors; they inherit into the shadow tree.
import { mount, unmount } from "svelte";

/**
 * Whether `el` is one of the browser's own fields a person types or picks in.
 * @param {EventTarget | null} el
 * @returns {el is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement}
 */
const isField = (el) => el instanceof Element && el.matches("input, select, textarea");

/**
 * Lets the browser's own text fields work in the shadow root. Pulsar's keymap listens on the
 * document, where a key typed in the shadow root has `host` as its target, not the field:
 *   - `body` binds Enter, Backspace and the arrows to commands, which keeps them from the field
 *     unless the target is under `.native-key-bindings` (keymaps/base.cson). Copy, cut, paste,
 *     undo and select-all reach a field through that class too (src/window-event-handler.js).
 *     So the host has the class while a field has focus, and only then;
 *   - with the class, Tab is `core:focus-next`, which looks for the next `[tabindex]` in the
 *     document and so leaves the shadow root. A Tab pressed in a field stops here, and the
 *     browser's own Tab moves between the fields.
 * Only fields in the shadow tree count. An element slotted in from outside, such as a Pulsar
 * text editor, sends its events through here too, and a Pulsar editor takes keys through a
 * hidden `<input>` of its own: with the class on the host, Pulsar's keymap would hand its
 * Backspace, Enter and arrows to the browser, and the editor would never see them.
 * @param {HTMLElement} host
 * @param {ShadowRoot} shadow
 * @returns {void}
 */
function nativeFields(host, shadow) {
  /** @param {Event} event */
  const inField = (event) => isField(event.target) && event.target.getRootNode() === shadow;
  shadow.addEventListener("focusin", (event) => host.classList.toggle("native-key-bindings", inField(event)));
  shadow.addEventListener("focusout", () => host.classList.remove("native-key-bindings"));
  shadow.addEventListener("keydown", (event) => {
    // A shadow root's listeners are typed for any event, so this says it is a key's.
    if (event instanceof KeyboardEvent && event.key === "Tab" && inField(event)) event.stopPropagation();
  });
}

/**
 * @template {Record<string, unknown>} Props
 * @template {Record<string, unknown>} Exports what the component exports, such as `serialize`
 * @param {HTMLElement} host the element that gets the shadow root
 * @param {import("svelte").Component<Props, Exports>} Component
 * @param {Props} props
 * @param {string} cssText the built stylesheet
 * @returns {import("./types/svelte-pane.ts").Mounted<Exports>}
 */
export function mountInShadow(host, Component, props, cssText) {
  host.classList.add("tranquil-ui");
  const shadow = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  shadow.adoptedStyleSheets = [sheet];
  const root = document.createElement("div");
  root.className = "tranquil-ui-root";
  shadow.append(root);
  nativeFields(host, shadow);
  const component = mount(Component, { target: root, props });
  return {
    component,
    // Sets dark or light: the root's `data-mode` for Tailwind's `dark:` variant, and the host's
    // `color-scheme`, which the shadow tree inherits for native controls and scrollbars.
    setMode(mode) {
      root.dataset.mode = mode;
      host.style.colorScheme = mode;
    },
    destroy: () => unmount(component),
  };
}
