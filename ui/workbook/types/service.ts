// What the workbook service (../service.ts) is given, and the models it hands the view. Types
// only. The service gets Pulsar and the rest of the package passed in (ServiceDeps), so it is
// typed against just the parts it uses and can be tested with stand-ins.
import type { Root } from "mdast";
import type { ActivePhase } from "./run-machine.ts";
import type { RunState } from "tranquil-automations/types/run-manager.ts";
import type { NoticeLevel, Question, RunPrompts } from "tranquil-automations/types/run-prompts.ts";
import type { WorkbookTab } from "tranquil-automations/types/run-tab.ts";
import type { TriggerString } from "tranquil-automations/types/triggers.ts";

export type { RunState };

/** The state an output block records: the run's, or "not-started" for a run that never began. */
export type OutputState = RunState | "not-started";

export interface Disposable {
  dispose(): void;
}

/** The parts of a Pulsar text editor the service reads. */
export interface EditorLike {
  getPath(): string | undefined;
  isModified(): boolean;
  onDidChangeModified(fn: () => void): Disposable;
}

export interface NoticeOptions {
  detail?: string;
  dismissable?: boolean;
}

/** The parts of Pulsar's `atom` the service uses. */
export interface PulsarLike {
  getConfigDirPath(): string;
  project: {
    relativizePath(p: string): [string | null, string];
    /** The project's folders. */
    getPaths(): string[];
  };
  workspace: {
    getTextEditors(): EditorLike[];
    observeTextEditors(fn: (editor: EditorLike) => void): Disposable;
    open(uri: string): Promise<unknown>;
  };
  notifications: {
    addWarning(message: string, options?: NoticeOptions): unknown;
    addError(message: string, options?: NoticeOptions): unknown;
  };
}

/** One page action a run recorded, without values (ADR-0026). */
export interface ActionEntry {
  verb: string;
  target?: string;
  site?: string;
  outcome: string;
  ms: number;
}

/** A run's record (lib/run-manager.js), as far as the service reads it. */
export interface RunRecord {
  runId: string;
  scriptPath: string;
  trigger: string;
  state: RunState;
  startedAt: number;
  endedAt?: number | null;
  output?: string;
  actions?: ActionEntry[];
  result?: unknown;
}

/** The run manager (lib/run-manager.js), as far as the service uses it. */
export interface RunManagerLike {
  /** The new run's id, or null when it was refused (its record arrives through onDidStartRun first). */
  run(options: { scriptPath: string; trigger: string; tab?: WorkbookTab; prompts?: RunPrompts }): Promise<string | null>;
  whenDone(runId: string): Promise<RunRecord>;
  onDidStartRun(fn: (record: RunRecord) => void): Disposable;
}

/** A script's grants (lib/permissions.js), as far as the run card's summary reads them. */
export interface Grants {
  browser?: boolean;
  "page-js"?: boolean;
  submit?: boolean;
  forms?: boolean;
  tabs?: boolean;
  clipboard?: boolean;
  sites?: string[];
  read: string[];
  write: string[];
  net: string[];
  run: string[];
}

/** The browser tab showing in the pane to a workbook's right. */
export interface RightTab {
  /** The address it shows: a web page's, or one of the browser's own for a blank tab. */
  url: string;
  /** What a step's run takes as its tab. The service only passes it on. */
  target: WorkbookTab;
}

/** The pane to a workbook's right (lib/workbook-tabs.js). */
export interface WorkbookTabs {
  /** The browser tab showing to the right of the workbook at `filePath`, or null when none is. */
  rightTab(filePath: string): RightTab | null;
  /**
   * Shows `url` in a browser tab to the workbook's right (a blank tab for null), splitting the
   * workbook's pane when nothing is there. Focus stays on the workbook.
   */
  open(filePath: string, url: string | null): void;
  /** Calls `fn` when what shows to the right may have changed: a tab, its page, or the panes. */
  onDidChange(fn: () => void): Disposable;
}

/** What the loader (lib/workbook-pane.js) passes the service. */
export interface ServiceDeps {
  pulsar: PulsarLike;
  /** The run manager once the package has activated; null before. */
  runManager(): RunManagerLike | null;
  runText(run: RunRecord): string;
  stateLabels: Readonly<Record<RunState, string>>;
  formatDuration(ms: number): string;
  parseHeader(source: string): { grants: Grants };
  renderGrants(grants: Grants): string[];
  /** A workbook step's run trigger (lib/triggers.js), from the workbook's path. */
  workbookTrigger(path: string): TriggerString;
  tabs: WorkbookTabs;
  /** Brings the workbook's tab to the front of its pane, without moving focus (lib/workbook-tabs.js). */
  showWorkbook(filePath: string): void;
}

// --- Models: what the view draws, plain data ---------------------------------------------------

/** A page a step's card can open to the workbook's right. A null `url` is a blank browser tab. */
export interface OpenPage {
  label: string;
  url: string | null;
}

/**
 * A browser step's pages: what its card can open, and why it can't run on what shows to the
 * workbook's right, or null when it can.
 */
export interface StepPages {
  open: OpenPage[];
  blocked: string | null;
}

/** A step's script as its run card shows it: what it may do, its source, and its pages if it uses the browser. */
export interface ScriptModel {
  grants: { summary: string; detail: string; error: boolean };
  source: string;
  pages?: StepPages;
}

/**
 * Where a step stands, one kind per thing its run card draws. `refused`: it can't run (a missing
 * id, a path outside the project, no script), and the card says why. `new`: it hasn't run yet.
 * `current`: its last output came from the script as it is now. `changed`: the script changed
 * since then. `running`: it's in a run, at `phase`. `template`: it's a step of a template, which
 * shows what it would run and never runs.
 */
export type StepState =
  | { kind: "refused"; reason: string }
  | { kind: "new" | "current" | "changed" | "template"; script: ScriptModel }
  | { kind: "running"; phase: ActivePhase; script: ScriptModel };

/** A question a step's run is asking the person: the permissions prompt, or a script's ui.confirm. */
export interface PromptModel extends Question {
  /** Which question this is, so an answer reaches the one the person saw. */
  number: number;
}

/** Something a step's run told the person: a script's ui.notify. */
export interface NoticeModel {
  level: NoticeLevel;
  message: string;
}

/**
 * A step's run card. `prompts` and `notices` are its run's, while it runs; they sit beside
 * `state`, not in it, so a step that can no longer run (its script was deleted mid-run) still
 * shows the question it is waiting on.
 */
export interface RunModel {
  kind: "run";
  key: string;
  id: string | undefined;
  path: string | null;
  state: StepState;
  prompts: PromptModel[];
  notices: NoticeModel[];
}

export interface FileModel {
  kind: "file";
  key: string;
  path: string | null;
  state: string;
  error: boolean;
  text?: string;
}

/** A run's output that Tranquil signed. */
export interface OutputModel {
  kind: "output";
  key: string;
  script: string;
  state: string;
  tone: "success" | "error" | "warning" | "surface";
  time: string;
  duration: string;
  text: string;
  result?: unknown;
  hasResult: boolean;
}

/** One row of the conversation: the person's signed message, or the LLM's reply (Markdown). */
export interface EntryModel {
  kind: "message" | "reply";
  key: string;
  time: string;
  summary: string;
  body: string;
  startOpen: boolean;
}

/** An output or message whose signature doesn't check out. */
export interface UnverifiedModel {
  kind: "unverified";
  label: string;
  body: string;
}

export type BlockModel = RunModel | FileModel | OutputModel | EntryModel | UnverifiedModel;

/** One field of a template's New Workbook form. */
export interface InputModel {
  id: string;
  label: string;
  required: boolean;
  /** What the field starts with: the input's default, or the first of its choices. */
  value: string;
  /** The answers allowed, drawn as a list to pick from; empty for a text field. */
  choices: string[];
}

/** A template's form. */
export interface TemplateModel {
  inputs: InputModel[];
}

/**
 * The template a workbook was made from, by its name, and how it stands now: as it was when the
 * workbook was made, changed since, or no longer where the workbook says it is.
 */
export interface OriginModel {
  name: string;
  state: "unchanged" | "changed" | "missing";
}

/** A template in the project, as Workbook: New lists it. */
export interface TemplateEntry {
  path: string;
  /** Its file name without the workbook ending. */
  name: string;
  /** Its path in its project folder, starting with that folder's name when several are open. */
  relative: string;
}

export type WorkbookModel =
  | { title: string; error: string }
  | {
    title: string;
    error?: undefined;
    warnings: string[];
    /** An editor holds unsaved changes to the workbook, so nothing may write it. */
    locked: boolean;
    /** Each task's checked state, in document order. */
    tasks: boolean[];
    /** The workbook's Markdown as the syntax tree it was parsed into once; the view draws it. */
    tree: Root;
    /** Where each block starts in the file, by its index: the view puts the block's card there. */
    blockStarts: number[];
    /** Every block's model, by its index in the document. */
    blocks: BlockModel[];
    /** The New Workbook form, when this workbook is a template; such a workbook is never written. */
    template: TemplateModel | null;
    /** The template this workbook was made from, when it was made from one. */
    origin: OriginModel | null;
  };

export interface WorkbookService {
  watchWorkbook(filePath: string, onModel: (model: WorkbookModel) => void): () => void;
  runStep(filePath: string, stepId: string): Promise<void>;
  /** Opens the page of a step's `index`-th open button to the workbook's right. */
  openPage(filePath: string, stepId: string, index: number): void;
  /** Answers question `number` of a step's run, if it is still the one being asked. */
  answerPrompt(filePath: string, stepId: string, number: number, yes: boolean): void;
  toggleTask(filePath: string, index: number, wasChecked: boolean): void;
  sendMessage(filePath: string, text: string, stepId?: string | null): boolean;
  openLink(filePath: string, href: string): void;
  /**
   * Makes a workbook from the template at `filePath` and the form's answers, by input id, and
   * opens it. Resolves to why it couldn't, for the form to show, or null once it's open.
   */
  createWorkbook(filePath: string, answers: Record<string, string>): Promise<string | null>;
  /** Opens the template the workbook at `filePath` was made from. */
  openTemplate(filePath: string): void;
  /** The templates in the project's folders. */
  templates(): Promise<TemplateEntry[]>;
}
