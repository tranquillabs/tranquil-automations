// What the workbook's UI entry (../main.js) takes from its loader (lib/workbook-pane.js) and
// gives back, and what the view hands the blocks drawn inside it (../context.js). Types only.
import type { ThemeMode } from "tranquil-automations/ui/common/core.ts";
import type { Disposable, TemplateEntry, WorkbookModel, WorkbookService } from "./service.ts";

/** What a workbook pane saved: its file, and how far down it was scrolled. */
export interface SavedWorkbook {
  filePath: string;
  scrollTop?: number;
}

/** The message box the loader makes: a Pulsar text editor, slotted into the view. */
export interface Composer {
  element: HTMLElement;
  getText(): string;
  clear(): void;
  focus(): void;
  /** Calls `fn` when the person sends with the keyboard. */
  onSubmit(fn: () => void): Disposable;
  destroy(): void;
}

/** What the loader gives to make a workbook's pane. */
export interface WorkbookPaneOptions {
  service: WorkbookService;
  composer: Composer;
  /** The built stylesheet. */
  css: string;
  /** The name Pulsar restores the pane by. */
  deserializer: string;
  themeMode(): ThemeMode;
  /** Calls `fn` when the app's active themes change. */
  onThemeChange(fn: () => void): Disposable;
}

/** What the loader gives to make Workbook: New's list of templates. */
export interface TemplatePickerOptions {
  templates: TemplateEntry[];
  onPick(template: TemplateEntry): void;
  onCancel(): void;
  css: string;
  themeMode(): ThemeMode;
}

/** Workbook: New's list, as the loader shows it in a modal panel. */
export interface TemplatePickerPanel {
  element: HTMLElement;
  /** Puts the cursor in the list's field. */
  focus(): void;
  destroy(): void;
}

/** What Workbook.svelte hands the blocks drawn inside the rendered Markdown (Block.svelte). */
export interface WorkbookContext {
  /** The workbook as last read; null before the first draw. */
  readonly model: WorkbookModel | null;
  /** Whether a row is open: as the person left it, or `byDefault`. */
  isOpen(key: string, byDefault: boolean): boolean;
  setOpen(key: string, open: boolean): void;
  onLink(href: string): void;
  onRun(stepId: string): void;
  onOpenPage(stepId: string, index: number): void;
  onAnswer(stepId: string, number: number, yes: boolean): void;
  /** The next message is about this step. */
  onAsk(stepId: string): void;
}
