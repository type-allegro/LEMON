// Closing the window while work that was started in the app runs (docs/desktop.md section 10.3): the
// page asks once. Pure but for the clock.

export interface ClosingOptions {
  /** How much runs. Does not reject. */
  running: () => Promise<number>;
  /** Has the page ask. */
  ask: (running: number) => void;
  /** Closes the window for good. */
  close: () => void;
}

/** How long the count may take, and how long the page may take to show the question. */
const COUNT_MS = 1_000;
const ANSWER_MS = 2_000;

export class Closing {
  private readonly options: ClosingOptions;
  private state: "open" | "counting" | "asked" | "closing" = "open";
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ClosingOptions) {
    this.options = options;
  }

  /** Nothing keeps the window open any more. */
  get isOver(): boolean {
    return this.state === "closing";
  }

  /** The person closes the window. True when it may close now; a second time it always does. */
  wanted(): boolean {
    if (this.state !== "open") return this.over();
    this.state = "counting";
    this.timer = setTimeout(() => this.close(), COUNT_MS);
    void this.options.running().then((running) => {
      if (this.state !== "counting") return;
      if (running === 0) return this.close();
      this.state = "asked";
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.close(), ANSWER_MS);
      this.options.ask(running);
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

  private close(): void {
    this.over();
    this.options.close();
  }
}
