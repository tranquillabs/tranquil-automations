"use babel";
const { CompositeDisposable, Disposable } = require("atom");

// Custom right-aligned tab-bar controls injected into every pane container's existing
// `.tab-bar` (center and all three docks) from this owned package. The tabs package is
// only read from / appended to, never modified.
//
// A file/URI populates its own controls through the registry (`register()` —
// exposed on the package, as a service, and on the automation `tranquil` API).
// Each pane renders the items registered for its *active* item's URL; a pane with
// nothing registered shows no cluster (the always-on system spans every pane, so
// we can't fill unmatched ones with placeholders).
//
// Right-alignment is done with `margin-left:auto` + a high flex `order`, so the
// injected node stays pinned right regardless of where the tabs package inserts
// new tab <li>s in the DOM.

// Every pane container. The bottom dock was originally left out — nothing registered controls
// there — but the Automation Runs panel is bottom-only, so leaving it out meant no cluster was
// ever injected into its tab-bar and its controls could not render at all. A container with
// nothing registered for its active item still shows no cluster, so including it costs nothing.
const LOCATIONS = ["center", "left", "right", "bottom"];
const INJECTED_FLAG = "tranquilPaneControls"; // dataset key on the tab-bar

// Registry of { match, items }. match: url string (exact) | RegExp | (item)=>bool.
const registry = [];
// Live re-render callbacks, one per injected pane; invoked when the registry
// changes so open panes pick up new/removed registrations immediately.
const rerenderers = new Set();

// Public: register control items for panes whose active item matches. Returns a
// Disposable that unregisters. `items` is an array of
// { id, icon|glyph, title, action?, className?, visible? } — action(ctx) is called on click.
// `icon`, `title`, `className` and `visible` may be functions, re-evaluated on each
// render so a control can reflect live state (e.g. a toggle that shows its current
// direction, or hide entirely while some condition holds) without unregistering.
function register(match, items) {
  const entry = { match, items: Array.isArray(items) ? items : [items] };
  registry.push(entry);
  refreshAll();
  return new Disposable(() => {
    const i = registry.indexOf(entry);
    if (i !== -1) registry.splice(i, 1);
    refreshAll();
  });
}

function refreshAll() {
  for (const render of rerenderers) render();
}

function urlOf(item) {
  return (item && (item.getURL?.() || item.getURI?.())) || "";
}

function matchesItem(match, item, url) {
  if (typeof match === "function") {
    try {
      return !!match(item);
    } catch (e) {
      return false;
    }
  }
  if (match instanceof RegExp) return match.test(url);
  if (typeof match === "string") return url === match;
  return false;
}

function itemsForPane(pane) {
  const item = pane.getActiveItem();
  const url = urlOf(item);
  const matched = [];
  for (const entry of registry) {
    if (matchesItem(entry.match, item, url)) matched.push(...entry.items);
  }
  return matched;
}

// Context handed to an item's action(ctx). Nothing here runs code in a page: a control that
// acts on a page calls the item's own methods (ctx.item) or a command (ctx.dispatch).
function contextFor(item, pane) {
  return {
    item,
    pane,
    dispatch: (command) =>
      atom.commands.dispatch(
        (item && atom.views.getView(item)) || pane.getElement(),
        command
      ),
  };
}

// (Re)build a pane's cluster from the registry for its current active item.
function renderCluster(pane, cluster) {
  const item = pane.getActiveItem();
  // visible may be a function, evaluated per-render like icon/title/className, so a
  // control can come and go with live state (e.g. tree-view's buttons while the
  // project is empty) without needing its own unregister/re-register.
  const defs = itemsForPane(pane).filter((def) =>
    def.visible === undefined
      ? true
      : typeof def.visible === "function"
      ? !!def.visible()
      : !!def.visible
  );
  cluster.textContent = "";

  for (const def of defs) {
    // icon/title may be functions, evaluated per-render, so a control can reflect
    // live state (e.g. a dock-side toggle showing the direction it will move).
    const icon = typeof def.icon === "function" ? def.icon() : def.icon;
    const title = typeof def.title === "function" ? def.title() : def.title;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.tabIndex = -1;
    btn.className = "tranquil-pane-controls-item";
    // Optional extra classes, so a control can carry transient state a swapped icon can't express
    // — the Runs panel's Cancel goes green with a spinner while the kill escalates. Evaluated per
    // render like icon/title, and space-separated for more than one.
    const extraClass = typeof def.className === "function" ? def.className() : def.className;
    if (extraClass) btn.classList.add(...String(extraClass).split(/\s+/).filter(Boolean));
    btn.title = title || "";
    btn.setAttribute("aria-label", title || def.id || "");
    // Prefer a named codicon (from tranquil-theme-icons' global font); `svg` is
    // inline markup for icons the codicon set lacks (draw with stroke/fill
    // `currentColor` so it themes like the font glyphs); fall back to a literal
    // Unicode glyph for callers/mockups that still use `glyph`.
    if (icon) {
      const glyph = document.createElement("span");
      glyph.className = "codicon codicon-" + icon;
      btn.appendChild(glyph);
    } else if (def.svg) {
      btn.innerHTML = def.svg;
    } else {
      btn.textContent = def.glyph || "";
    }

    if (typeof def.action === "function") {
      // Wired items get the -item-action modifier (vs. static placeholders).
      btn.classList.add("tranquil-pane-controls-item-action");
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        try {
          def.action(contextFor(pane.getActiveItem(), pane));
        } catch (err) {
          console.error(
            "[tranquil-automations] pane control action failed:",
            err
          );
        }
      });
    }
    cluster.appendChild(btn);
  }

  // A closed/empty pane keeps its tab-bar; hide the cluster when there's nothing
  // to show for it.
  cluster.style.display = pane.getItems().length && defs.length ? "" : "none";
}

// Injects the cluster into a tab-bar (once) and keeps it re-rendered as the
// pane's active item changes and as the registry changes; removed on destroy.
function injectInto(tabBar, pane, disposables) {
  if (!tabBar || tabBar.dataset[INJECTED_FLAG]) return;
  tabBar.dataset[INJECTED_FLAG] = "1";
  const cluster = document.createElement("div");
  cluster.className = "tranquil-pane-controls";
  tabBar.appendChild(cluster);

  const render = () => renderCluster(pane, cluster);
  rerenderers.add(render);
  render();

  disposables.add(pane.onDidChangeActiveItem(render));
  disposables.add(pane.onDidAddItem(render));
  disposables.add(pane.onDidRemoveItem(render));
  // Matchers read the item's path (a `.ts` or `.md` editor), and the first save of an untitled
  // file, or Save As, changes it without any pane event above. So follow the active item's path,
  // moving to each new active item as it changes.
  let pathChanges = null;
  disposables.add(
    pane.observeActiveItem((item) => {
      pathChanges?.dispose();
      pathChanges = typeof item?.onDidChangePath === "function" ? item.onDidChangePath(render) : null;
    })
  );
  disposables.add(new Disposable(() => pathChanges?.dispose()));
  // Project-state-driven `visible` gates (e.g. tree-view's buttons while the
  // project is empty) don't fire any of the pane events above on their own.
  disposables.add(atom.project.onDidChangePaths(render));
  disposables.add(
    pane.onDidDestroy(() => {
      rerenderers.delete(render);
      cluster.remove();
      delete tabBar.dataset[INJECTED_FLAG];
    })
  );
}

// The tabs package may build the `.tab-bar` after our observePanes callback
// fires, so if it's missing we watch the pane element for it to appear.
function injectWhenReady(pane, disposables) {
  const paneEl = pane.getElement();
  if (!paneEl) return;

  const existing = paneEl.querySelector(".tab-bar");
  if (existing) {
    injectInto(existing, pane, disposables);
    return;
  }

  const observer = new MutationObserver(() => {
    const tabBar = paneEl.querySelector(".tab-bar");
    if (tabBar) {
      injectInto(tabBar, pane, disposables);
      observer.disconnect();
    }
  });
  observer.observe(paneEl, { childList: true, subtree: true });
  disposables.add(new Disposable(() => observer.disconnect()));
}

// Sets up injection across every pane container. Returns a Disposable.
function activate() {
  const subscriptions = new CompositeDisposable();

  const containers = [
    atom.workspace.getCenter(),
    atom.workspace.getLeftDock(),
    atom.workspace.getRightDock(),
    atom.workspace.getBottomDock(),
  ];

  for (const container of containers) {
    subscriptions.add(
      container.observePanes((pane) => {
        if (!LOCATIONS.includes(pane.getContainer().getLocation())) return;
        injectWhenReady(pane, subscriptions);
      })
    );
  }

  // Remove injected clusters on teardown.
  subscriptions.add(
    new Disposable(() => {
      document
        .querySelectorAll(".tranquil-pane-controls")
        .forEach((el) => el.remove());
    })
  );

  return subscriptions;
}

// Repaint every cluster. register()/dispose() already do this, but a consumer whose button
// LABEL or ICON depends on live state (tranquil-debug's continue/pause, whose step buttons are
// only enabled while paused) has no other way to ask for a re-render: icon and title may be
// functions, but they are only re-evaluated when something else triggers a render.
function refresh() {
  refreshAll();
}

module.exports = { activate, register, refresh };
