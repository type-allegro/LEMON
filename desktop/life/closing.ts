// Closing the window while work that was started in the app runs, or while a file has text that is
// not saved (docs/desktop.md section 10.3): the page asks. What else would end the program over such
// text is refused. Pure but for the clock.
import type { Action } from "../../shared/bridge.ts";
import { coded, refusal } from "../update/words.ts";

export interface ClosingOptions {
  /** How much runs. Does not reject. */
  running: () => Promise<number>;
  /** Has the page ask. */
  ask: (running: number, unsaved: number) => void;
  /** Closes the window for good. */
  close: () => void;
}

/** Why an update is not applied and LEMON is not removed while a file has text that is not saved. */
export const UNSAVED = coded(
  "closing.unsaved.refused",
  "Save or discard the text that is not saved in the file view first.",
);

/** How long the count may take, and how long the page may take to show the question. */
const COUNT_MS = 1_000;
const ANSWER_MS = 2_000;

export class Closing {
  private readonly options: ClosingOptions;
  private state: "open" | "counting" | "asked" | "closing" = "open";
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** How many files of the page have text that is not saved. */
  private files = 0;

  constructor(options: ClosingOptions) {
    this.options = options;
  }

  /** Nothing keeps the window open any more. */
  get isOver(): boolean {
    return this.state === "closing";
  }

  /** What the page says of its files with text that is not saved, 0 for a page that is gone. */
  unsaved(files: number): void {
    this.files = files;
  }

  /** A file of the page has text that is not saved. */
  get hasUnsaved(): boolean {
    return this.files > 0;
  }

  /**
   * Applying an update and removing LEMON end the program without the question, so neither is begun
   * over text that is not saved.
   */
  refuseOverText(action: Extract<Action, { do: "update" | "remove" }>): void {
    if (!this.hasUnsaved || (action.do === "update" && action.what !== "apply")) return;
    throw refusal("conflict", UNSAVED);
  }

  /**
   * The person closes the window. True when it may close now, which it always may while the question
   * of an earlier time is not answered.
   */
  wanted(): boolean {
    if (this.state !== "open") return this.over();
    this.state = "counting";
    // Work that cannot be counted in time keeps no window open; text that is not saved still does.
    this.timer = setTimeout(() => this.counted(0), COUNT_MS);
    void this.options.running().then((running) => {
      if (this.state === "counting") this.counted(running);
    });
    return false;
  }

  /** The page has the question: from now on the person has all the time there is. */
  heard(): void {
    if (this.state === "asked") clearTimeout(this.timer);
  }

  /** Nothing is asked any more: the answer is known, or the page that asked is gone. */
  over(): true {
    clearTimeout(this.timer);
    this.state = "closing";
    return true;
  }

  /** The window stays after all, and the next time it asks again. */
  stays(): void {
    clearTimeout(this.timer);
    this.state = "open";
  }

  private counted(running: number): void {
    if (running === 0 && this.files === 0) return this.close();
    this.state = "asked";
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), ANSWER_MS);
    this.options.ask(running, this.files);
  }

  private close(): void {
    this.over();
    this.options.close();
  }
}
