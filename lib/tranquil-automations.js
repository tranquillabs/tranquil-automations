"use babel";
const { CompositeDisposable, Disposable } = require("atom");
const { ipcRenderer } = require("electron");
const { githubUrls, demoUrls } = require("./constants.js");
const rpc = require("tranquil-rpc");
const paneControls = require("./pane-controls.js");
const { setting } = require("./settings.js");
const paneControlsCapability = require("./pane-controls-capability.js");
const treeViewControls = require("./tree-view-controls.js");
const tabControls = require("./tab-controls.js");
const markdownPreviewControl = require("./markdown-preview-control.js");
const workbookModeControl = require("./workbook-mode-control.js");
const runAutomationControl = require("./run-automation-control.js");
const runsPanelControls = require("./runs-panel-controls.js");
const folderCounts = require("./folder-counts.js");
const rowActions = require("./row-actions.js");
const VerticalTabsView = require("./vertical-tabs-view.js");
const RunManager = require("./run-manager.js");
const denoConfigSeed = require("./deno-config-seed.js");
const runnerCapabilities = require("./runner-capabilities.js");
const AutomationRunsView = require("./runs-panel.js");
const workbooks = require("./workbook-pane.js");
const { newWorkbook } = require("./workbook-new.js");
const { notify } = require("./notify.js");
const { revokeAllApprovals } = require("./consent.js");
const selectionGuard = require("./selection-guard.js");
const triggers = require("./triggers.js");
const fs = require("fs");
const path = require("path");

export default {
  subscriptions: null,

  // Deserializer for the vertical tab list. Declared in package.json under
  // `deserializers` (not registered in activate()) so Pulsar installs it at
  // package LOAD time — BEFORE the workspace deserializes its state. Registering
  // it in activate() (which runs after workspace deserialize) was too late: the
  // restored item was dropped, its right dock came back empty→hidden, and the
  // showVerticalTabs observer then recreated + revealed the panel, reopening a
  // dock the user had closed. With the item restored here, the dock's own
  // visibility restores correctly and the observer leaves it alone.
  deserializeVerticalTabs(state) {
    return new VerticalTabsView(state);
  },

  // Same load-time rule as above: the Runs panel restores from the last session before
  // activate() runs; it late-binds to the RunManager via setRunManager in activate.
  deserializeRunsPanel(state) {
    return new AutomationRunsView(state);
  },

  // Same load-time rule again, for workbook views (ADR-0030). A workbook deleted since the last
  // session isn't restored.
  deserializeWorkbook(state) {
    return state && state.filePath && fs.existsSync(state.filePath) ? workbooks.openWorkbookPane(state) : undefined;
  },

  activate(state) {
    this.services = {};
    this.subscriptions = new CompositeDisposable();

    // The Deno runner (ADR-0022): refresh the fallback deno.json (import-map file: URL must
    // track the installed package location) and restore run history.
    denoConfigSeed.seed();
    this.runManager = new RunManager(state && state.runManager);
    AutomationRunsView.setRunManager(this.runManager);
    workbooks.setRunManager(this.runManager);


    // Runs panel: opener + toggle + failure-notification click-through.
    this.subscriptions.add(
      atom.workspace.addOpener((uri) =>
        uri === AutomationRunsView.URI ? new AutomationRunsView() : undefined
      )
    );

    // Workbooks (ADR-0030): a *.workbook.md opens in the workbook view. Any other path declines
    // with undefined, so it falls through to the text editor.
    this.subscriptions.add(
      atom.workspace.addOpener((uri) =>
        workbooks.isWorkbookPath(uri) ? workbooks.openWorkbookPane({ filePath: uri }) : undefined
      )
    );
    const showRunsPanel = async (runId) => {
      const item = await atom.workspace.open(AutomationRunsView.URI, { activatePane: false });
      const container = atom.workspace.paneContainerForItem?.(item);
      if (container && typeof container.show === "function") container.show();
      if (runId && item instanceof AutomationRunsView) item.selectRun(runId);
      return item;
    };
    this.runManager.onShowRuns = (runId) => showRunsPanel(runId);
    this.subscriptions.add(
      atom.commands.add("atom-workspace", {
        "tranquil-automations:toggle-runs-panel": {
          displayName: "SDK: Toggle Runs Panel",
          // Toggles the PANEL, not the dock. Closing used to call container.hide(), which took the
          // whole bottom dock with it — hiding the Terminal and anything else sharing it, and
          // leaving the runs item still there so the dock came back with it next time. Destroying
          // the item removes just this panel; the dock stays open for its other tabs, and empties
          // itself only when nothing is left, which is Atom's own behaviour for an empty dock.
          //
          // Present but hidden (the user closed the dock with Cmd-J) counts as "not showing", so
          // the key reveals it rather than destroying something that was never visible.
          didDispatch: () => {
            const existing = atom.workspace
              .getPaneItems()
              .find((it) => it instanceof AutomationRunsView);
            const container =
              existing && atom.workspace.paneContainerForItem?.(existing);
            const showing =
              !!container &&
              typeof container.isVisible === "function" &&
              container.isVisible();
            if (existing && showing) {
              const pane = atom.workspace.paneForItem(existing);
              if (pane) pane.destroyItem(existing);
              else existing.destroy?.();
            } else {
              showRunsPanel();
            }
          },
        },
      })
    );

    this.subscriptions.add(
      atom.commands.add("atom-workspace", {
        // Lists the project's workbook templates; the one picked opens with its New Workbook form.
        "tranquil-automations:new-workbook": {
          displayName: "Workbook: New",
          didDispatch: () => newWorkbook(),
        },
        "tranquil-automations:run-automation": {
          displayName: "SDK: Run Automation",
          didDispatch: () => this.runAutomation(),
        },
        // Runs the script with its page write verbs (fill, clear, upload, click, press) checking
        // their targets and the parts they need on the live page instead of acting; everything
        // else runs as usual (ADR-0026).
        "tranquil-automations:check-custom-parts": {
          displayName: "SDK: Check Custom Parts",
          didDispatch: () => this.runAutomation(undefined, { checkParts: true }),
        },
        // Drafts a custom parts map for the form in the active tab (ADR-0026).
        "tranquil-automations:map-custom-parts": {
          displayName: "SDK: Map Custom Parts",
          didDispatch: () => this.mapCustomParts(),
        },
        "tranquil-automations:register-current-file": {
          displayName: "SDK: Register Current File",
          didDispatch: () => this.registerCurrentFile(),
        },
        "tranquil-automations:unregister-current-file": {
          displayName: "SDK: Unregister Current File",
          didDispatch: () => this.unregisterCurrentFile(),
        },
        "tranquil-automations:revoke-all-permissions": {
          displayName: "SDK: Revoke All Permissions",
          didDispatch: () => this.revokeAllPermissions(),
        },
      })
    );

    ipcRenderer.on("uri-message", (event, url) => {
      atom.workspace.open(url);
    });

    // Vertical tab list: a right-dock panel that mirrors the main (center)
    // view's open tabs; clicking one activates it in the center. The panel is a
    // normal workspace item, so it restores across reloads via its deserializer
    // — registered at load time through package.json (`deserializers`), see
    // `deserializeVerticalTabs` above.
    this.subscriptions.add(
      atom.workspace.addOpener((uri) =>
        uri === VerticalTabsView.URI ? new VerticalTabsView() : undefined
      )
    );
    // Helpers for showing/finding the panel. activatePane:false keeps keyboard
    // focus in the editor, but that leaves the target dock hidden — and a dock
    // can also be closed while the panel item still exists inside it. So whenever
    // vertical tabs are on, show the item's container explicitly (it's a Dock
    // with show()/isVisible(); the center container has neither, hence the guards).
    const findVerticalTabs = () =>
      atom.workspace
        .getPaneItems()
        .find((it) => it instanceof VerticalTabsView);
    // Retry briefly: right after workspace.open() resolves, the item→container registry
    // entry can lag, paneContainerForItem returns undefined, and a one-shot show() is
    // silently skipped — leaving the dock closed with the panel inside (races in fresh
    // windows; caught by the ADR-0012 smoke suite).
    const revealVerticalTabs = (item) => {
      const attempt = (tries) => {
        const container =
          atom.workspace.paneContainerForItem &&
          atom.workspace.paneContainerForItem(item);
        if (container && typeof container.show === "function") return container.show();
        if (tries > 0) setTimeout(() => attempt(tries - 1), 100);
      };
      attempt(10);
    };
    const verticalTabsVisible = (item) => {
      const container =
        item &&
        atom.workspace.paneContainerForItem &&
        atom.workspace.paneContainerForItem(item);
      // No isVisible() => the center container, which is always visible.
      return !!(
        container &&
        (typeof container.isVisible !== "function" || container.isVisible())
      );
    };

    this.subscriptions.add(
      atom.commands.add("atom-workspace", {
        "tranquil-automations:toggle-vertical-tabs": {
          displayName: "Tabs: Toggle Vertical Tab List",
          didDispatch: () => {
            const existing = findVerticalTabs();
            if (verticalTabsVisible(existing)) {
              // Visible → hide it.
              atom.config.set(setting("showVerticalTabs"), false);
            } else if (
              atom.config.get(setting("showVerticalTabs"))
            ) {
              // Config already on but the dock is closed — reveal it directly
              // (a no-op config re-set wouldn't re-fire the observer).
              if (existing) revealVerticalTabs(existing);
              else
                atom.workspace
                  .open(VerticalTabsView.URI, { activatePane: false })
                  .then(revealVerticalTabs);
            } else {
              atom.config.set(setting("showVerticalTabs"), true);
            }
          },
        },
      })
    );
    // Config drives visibility so the settings checkbox and the command stay in
    // sync and the choice persists. When on, reveal (open the item if it's
    // missing, else just show its — possibly closed — dock).
    //
    // `observe` fires immediately on activation (window load) and then on every
    // change. On that first load-time call we must NOT force the dock open when
    // the panel item already exists: it was restored from the last session, and
    // the user may have closed its dock before reloading — forcing `show()` here
    // reopened a dock they had deliberately closed. So on load we only reveal
    // when there's no restored item yet (a fresh window, where showing vertical
    // tabs is the intended default); an existing item keeps whatever dock
    // visibility was restored. Any later user-driven change always reveals.
    let verticalTabsInitialObserve = true;
    this.subscriptions.add(
      atom.config.observe(setting("showVerticalTabs"), (on) => {
        const initial = verticalTabsInitialObserve;
        verticalTabsInitialObserve = false;
        const existing = findVerticalTabs();
        if (on) {
          if (existing) {
            if (!initial) revealVerticalTabs(existing);
          } else {
            atom.workspace
              .open(VerticalTabsView.URI, { activatePane: false })
              .then(revealVerticalTabs);
          }
        } else if (existing) {
          atom.workspace.paneForItem(existing)?.destroyItem(existing);
        }
      })
    );

    const instrumented = new WeakSet();

    this.subscriptions.add(
      atom.workspace.observeActivePaneItem((item) => {
        const webView = item?.view?.htmlv?.[0];
        // Only remember automation editors as the fallback script source — output files
        // like page-info.txt must not clobber it, or running while a browser tab
        // is focused would pick up the wrong editor.
        const editorPath = item?.getPath?.();
        if (editorPath?.endsWith(".ts") || editorPath?.endsWith(".js")) {
          this._lastEditor = item;
        }
        if (!webView || instrumented.has(webView)) return;
        instrumented.add(webView);

        // App-managed URL triggers (ADR-0022): config-driven `autoInjectScripts` entries run
        // matching scripts through the Deno runner with TRANQUIL_TRIGGER=url:<url>. Debounced
        // per (script, url) — a page can fire did-stop-loading several times per load.
        const inject = () => {
          try {
            const url = webView.getURL();
            if (!url) return;

            this.services.tabs?.colorizeActiveTabs();

            const autoInjects = atom.config.get(setting("autoInjectScripts")) || [];
            for (const { pattern, path: filePath } of autoInjects) {
              if (!new RegExp(pattern).test(url) || !fs.existsSync(filePath)) continue;
              if (!filePath.endsWith(".ts")) {
                this._warnLegacyScript(filePath);
                continue;
              }
              this._urlTriggerDebounce = this._urlTriggerDebounce || new Map();
              const key = `${filePath}|${url}`;
              const last = this._urlTriggerDebounce.get(key) || 0;
              if (Date.now() - last < 2000) continue;
              this._urlTriggerDebounce.set(key, Date.now());
              this.runManager.run({ scriptPath: filePath, trigger: triggers.urlTrigger(url) });
            }
          } catch (e) {
            // Webview not yet attached to DOM — did-stop-loading will retry
          }
        };

        webView.addEventListener("did-stop-loading", inject);
        inject();
      })
    );

    const saved = atom.config.get(setting("registeredAutomations")) || [];
    saved.forEach(({ name, path: filePath }) => this.registerAutomationCommand(name, filePath));

    // Pane controls are an always-on feature:
    //  - inject the tab-bar clusters across center + left/right docks,
    //  - register the tree-view's own controls (New File / Folder / Refresh / Collapse),
    //  - register the RPC capabilities so ANY trusted page can self-register its controls,
    //  - give untrusted browser / custom HTML pages a host-defined default (reload).
    this.subscriptions.add(paneControls.activate());
    this.subscriptions.add(treeViewControls.activate());
    this.subscriptions.add(tabControls.activate());
    this.subscriptions.add(markdownPreviewControl.activate());
    this.subscriptions.add(workbookModeControl.activate());
    this.subscriptions.add(runsPanelControls.activate());
    this.subscriptions.add(
      runAutomationControl.activate(
        (editor) => this.runAutomation(editor),
        (scriptPath) => this.runManager.isDebugging(scriptPath)
      )
    );
    // Bring the Run button back when a debug run ends. Its matcher calls isDebugging(), but
    // pane-controls only re-renders on its own triggers (active item, registry change), and the
    // moment isDebugging() flips is none of them: ending a session tears down tranquil-debug's
    // transport row and refreshes SYNCHRONOUSLY, while the Deno child only exits afterwards —
    // closing the inspector socket is what lets it exit at all. So that refresh still sees a live
    // debug child, and by the time the child is actually gone nothing is left to trigger a render.
    // Without this, Run stays hidden until some unrelated render happens to run.
    //
    // Filtered to debug runs that have left flight, so the output chunks of a chatty run — which
    // emit did-update on every line while still "running" — do not repaint every cluster.
    this.subscriptions.add(
      this.runManager.onDidUpdate((record) => {
        if (
          record &&
          record.state !== "running" &&
          record.state !== "paused"
        ) {
          paneControls.refresh();
        }
      })
    );
    paneControlsCapability.registerCapabilities(rpc);
    this.subscriptions.add(
      paneControlsCapability.registerDefaultRemoteControls(rpc)
    );

    // Runner-audience capabilities (ADR-0022): tabs/ui/clipboard/workspace/config served to
    // Deno automation children over the token bridge. Webview guests never see these.
    runnerCapabilities.registerRunnerCapabilities(rpc, this.runManager);

    // Direct-child count badges on collapsed tree-view folders.
    if (atom.config.get(setting("showFolderCounts"))) {
      this.subscriptions.add(folderCounts.activate());
    }

    // Hover rename/delete buttons on tree-view rows.
    if (atom.config.get(setting("showRowActions"))) {
      this.subscriptions.add(rowActions.activate());
    }
  },


  // The Deno runner path (ADR-0022): run a .ts automation — the selection when there is one
  // (via <scriptDir>/.runs/<runId>.ts), else the whole file. `editor` is supplied by the
  // tab-bar run button (that specific file); the keymap/palette pass nothing and fall back to
  // the active (or last-focused) editor.
  runAutomation(editor, { checkParts = false } = {}) {
    editor = editor || atom.workspace.getActiveTextEditor() || this._lastEditor;
    if (!editor) return notify("addWarning", "No active editor");
    const filePath = editor.getPath();
    if (!filePath) return notify("addWarning", "Save the automation first");
    if (filePath.endsWith(".js")) {
      return notify("addWarning", "Automations are now TypeScript", {
        detail: "Rename the script to .ts and import from \"tranquil/automation\" — see Automations/README.",
      });
    }
    if (!filePath.endsWith(".ts")) {
      return notify("addWarning", "Active file is not a .ts automation");
    }
    // Running a selection is implicit — any leftover highlight silently changes what Run does —
    // so a half-selected block gets executed as a standalone file and Deno reports a syntax error
    // against a temp file the user never wrote. Catch the obvious case and say what happened.
    const selected = editor.getSelectedText();
    const problem = selectionGuard.selectionProblem(selected);
    if (problem) {
      return notify("addWarning", "That selection cannot run on its own", {
        detail: `${problem}\n\nSelect whole statements, or clear the selection to run the file.`,
      });
    }

    this.runManager.run({
      scriptPath: filePath,
      sourceOverride: selected || undefined,
      trigger: triggers.MANUAL,
      checkParts,
    });
  },

  // SDK: Map Custom Parts. Runs the built-in script that drafts a custom parts map for the
  // form in the active tab (it may only read the page), then opens the draft as TypeScript in a new
  // editor, to paste into a script or save as the user's own module (ADR-0026).
  async mapCustomParts() {
    const runId = await this.runManager.run({
      scriptPath: RunManager.builtinScript("map-custom-parts.ts"),
      trigger: triggers.MANUAL,
    });
    if (!runId) return; // refused or not approved: the run manager has already said why
    const record = await this.runManager.whenDone(runId);
    const draft = record.result && record.result.draft;
    if (record.state !== "succeeded" || typeof draft !== "string") return; // failures are reported with the run
    // autoHeight: false, as the workspace sets for a file it opens. An editor built without it
    // grows to the height of its text, so its pane cuts it off and it cannot scroll.
    const editor = atom.workspace.buildTextEditor({ autoHeight: false });
    editor.setText(draft);
    atom.grammars.assignLanguageMode(editor.getBuffer(), "source.ts");
    await atom.workspace.open(editor, { location: "center" });
  },

  // One warning per legacy .js script per session — kept entries are preserved (no silent
  // data loss), they just point at the migration instead of running.
  _warnLegacyScript(filePath) {
    this._legacyWarned = this._legacyWarned || new Set();
    if (this._legacyWarned.has(filePath)) return;
    this._legacyWarned.add(filePath);
    notify("addWarning", "Automations are now TypeScript", {
      detail: `${path.basename(filePath)} is a .js script — rename it to .ts and import from "tranquil/automation". See Automations/README.`,
    });
  },

  registerAutomationCommand(name, filePath) {
    const key = `tranquil-automations:automation-${filePath.replace(/\W+/g, "-")}`;
    const disposable = atom.commands.add("atom-workspace", {
      [key]: {
        displayName: `Automation: ${name}`,
        didDispatch: () => {
          if (!filePath.endsWith(".ts")) return this._warnLegacyScript(filePath);
          this.runManager.run({ scriptPath: filePath, trigger: triggers.commandTrigger(name) });
        },
      },
    });
    this._automationDisposables = this._automationDisposables || new Map();
    this._automationDisposables.set(filePath, disposable);
    this.subscriptions.add(disposable);
  },

  registerCurrentFile() {
    const editor = atom.workspace.getActiveTextEditor();
    if (!editor) return notify("addWarning", "No active editor");
    const filePath = editor.getPath();
    if (!filePath || !filePath.endsWith(".ts")) {
      return notify("addWarning", "Active file is not a .ts automation");
    }

    const saved = atom.config.get(setting("registeredAutomations")) || [];
    if (saved.some((r) => r.path === filePath)) {
      const existing = saved.find((r) => r.path === filePath);
      return notify("addInfo", `Already registered: Automation: ${existing.name}`);
    }

    const name = path
      .basename(filePath, ".ts")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());

    saved.push({ name, path: filePath });
    atom.config.set(setting("registeredAutomations"), saved);
    this.registerAutomationCommand(name, filePath);
    notify("addSuccess", `Registered: Automation: ${name}`);
  },

  // Forget every stored consent approval, so each script asks again on its next run. There is no
  // confirmation step: revoking only ever makes the app ask MORE, and the cost of a misfire is one
  // extra prompt. The toast names the count so it is obvious whether anything was actually held.
  revokeAllPermissions() {
    const revoked = revokeAllApprovals();
    if (revoked === 0) {
      return notify("addInfo", "No stored permissions to revoke");
    }
    notify("addSuccess", `Revoked permissions for ${revoked} script${revoked === 1 ? "" : "s"}`, {
      detail: "Each will ask for approval again the next time it runs.",
    });
  },

  unregisterCurrentFile() {
    const editor = atom.workspace.getActiveTextEditor();
    if (!editor) return notify("addWarning", "No active editor");
    const filePath = editor.getPath();
    if (!filePath) return notify("addWarning", "File has no path");

    const saved = atom.config.get(setting("registeredAutomations")) || [];
    const entry = saved.find((r) => r.path === filePath);
    if (!entry) return notify("addWarning", "File is not registered");

    atom.config.set(
      setting("registeredAutomations"),
      saved.filter((r) => r.path !== filePath)
    );

    const disposable = this._automationDisposables?.get(filePath);
    if (disposable) {
      disposable.dispose();
      this._automationDisposables.delete(filePath);
    }

    notify("addInfo", `Unregistered: Automation: ${entry.name}`);
  },

  deactivate() {
    this.runManager?.dispose();
    this.subscriptions.dispose();
  },

  // atom.file-icons (tranquil-theme-icons): file-type icons for the vertical tab
  // list's editor/file rows, matching the tree-view mapping.
  consumeFileIcons(service) {
    VerticalTabsView.setFileIconService(service);
    return new Disposable(() => VerticalTabsView.setFileIconService(null));
  },

  serialize() {
    return { runManager: this.runManager ? this.runManager.serialize() : undefined };
  },

  provideAutomations() {
    return { githubUrls, demoUrls };
  },

  // Lets other packages register tab-bar pane controls (see pane-controls.js).
  providePaneControls() {
    return { register: paneControls.register, refresh: paneControls.refresh };
  },

  // The runner surface tranquil-debug drives (ADR-0025). Debugging deliberately ignores any text
  // selection: a selection runs through a temp <scriptDir>/.runs/<runId>.ts entry, whose script
  // URL and line offsets would not match the file the user set breakpoints in — breakpoints would
  // silently never bind. Debug always runs the whole file.
  provideAutomationRunner() {
    const rm = this.runManager;
    return {
      // Deno executes what is on disk, so a dirty buffer puts breakpoints on lines the debugger
      // never sees — save before starting a debug run. Deliberately not saved for you: an editor
      // that writes your file because you pressed Run is doing something you did not ask for.
      runDebug: ({ scriptPath }) => rm.run({ scriptPath, trigger: triggers.DEBUG, debug: true }),
      cancel: (runId, opts) => rm.cancel(runId, "cancelled", opts),
      setPaused: (runId, paused) => rm.setPaused(runId, paused),
      find: (runId) => rm.find(runId),
      onDidStartInspector: (cb) => rm.onDidStartInspector(cb),
      onDidUpdate: (cb) => rm.onDidUpdate(cb),
    };
  },

  consumeTabs(service) {
    this.services.tabs = service;
  },
};
