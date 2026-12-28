// When the window comes forward, and what happens when it may not (docs/desktop.md section 5.7).
// Without Electron: `forward.ts` holds what each system needs.
import type { CallId } from "../../shared/app.ts";

export interface ComingOptions {
  /**
   * Brings the window forward, `clicked` for a click on a notification. Resolves whether it has the
   * focus, once the system has decided.
   */
  come: (clicked: boolean) => Promise<boolean>;
  /** Says in a notification that LEMON is open, for a call or because it was started again. */
  tell: (call: CallId | null) => void;
  /** `moving`: the window may be hidden for a moment, and is not to be taken for a hidden one. */
  onMoving: (moving: boolean) => void;
}

/** Everything that is asked within this time is one coming forward. */
const ONCE_MS = 1_000;
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class Coming {
  private readonly options: ComingOptions;
  private about: { call: CallId | null } | null = null;
  private busy = false;
  /** The coming forward that is at work. */
  private moving: Promise<void> | null = null;

  constructor(options: ComingOptions) {
    this.options = options;
  }

  /** The person called, or started the program again. */
  ask(call: CallId | null): void {
    this.about = { call: call ?? this.about?.call ?? null };
    if (!this.busy) void this.forward();
  }

  /** The person clicked a notification: whatever happens, no other one follows. */
  async clicked(): Promise<void> {
    this.about = null;
    await this.come(true);
  }

  private async forward(): Promise<void> {
    this.busy = true;
    const second = wait(ONCE_MS);
    const focused = await this.come(false);
    const { about } = this;
    this.about = null;
    if (!focused && about) this.options.tell(about.call);
    await second;
    this.busy = false;
    // A call after the look: a window that has the focus is not touched.
    if (this.about) void this.forward();
  }

  /** One after the other: each of them hides, shows or raises the same window. */
  private async come(clicked: boolean): Promise<boolean> {
    while (this.moving) await this.moving;
    const { come, onMoving } = this.options;
    let over = () => {};
    this.moving = new Promise<void>((done) => (over = done));
    onMoving(true);
    try {
      return await come(clicked);
    } finally {
      this.moving = null;
      onMoving(false);
      over();
    }
  }
}
