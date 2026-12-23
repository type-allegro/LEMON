// What the session page acknowledged (docs/extension.md section 5.5): every `rendered` message
// names the state `rev` and the key `echo` that the page painted. The page sends it two animation
// frames after the render, so the browser composited the frame it names; a screenshot that waits
// for it does not capture the frame before.

/** The fields of `rendered` that name a frame. */
export interface Rendered {
  rev?: number;
  echo?: number;
  mode?: "message" | "newTask";
}

/** What a test waits for: the newest state and the newest key that were sent. */
export interface Frame {
  rev: number;
  echo: number;
}

/** The longest a test waits for the page to acknowledge a frame. */
export const PAINT_TIMEOUT_MS = 8000;

export class PaintLedger {
  /** The rev of the newest state the page acknowledged, -1 before the first. */
  rev = -1;
  /** The echo of the newest key the page acknowledged, 0 before the first. */
  echo = 0;
  /** The composer mode of the newest acknowledged frame, null before the first. */
  mode: "message" | "newTask" | null = null;
  /** How many `rendered` messages arrived; each one is a frame that is already on screen. */
  acks = 0;
  private readonly waiters = new Set<() => void>();

  /** A `rendered` message arrived: it can only name a newer frame than an earlier one did. */
  record(message: Rendered): void {
    this.acks += 1;
    if (message.rev !== undefined) this.rev = Math.max(this.rev, message.rev);
    if (message.echo !== undefined) this.echo = Math.max(this.echo, message.echo);
    if (message.mode !== undefined) this.mode = message.mode;
    for (const wake of [...this.waiters]) wake();
  }

  /** A new page has painted nothing: an acknowledgement of the old page proves nothing about it. */
  reset(): void {
    this.rev = -1;
    this.echo = 0;
    this.mode = null;
  }

  /** The page acknowledged `frame` or a later one. */
  reached(frame: Frame): boolean {
    return this.rev >= frame.rev && this.echo >= frame.echo;
  }

  /** Resolves with the number of the acknowledgement that proved `frame`. */
  until(frame: Frame, timeoutMs = PAINT_TIMEOUT_MS): Promise<number> {
    if (this.reached(frame)) return Promise.resolve(this.acks);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error("The session window did not finish painting."));
      }, timeoutMs);
      const check = () => {
        if (!this.reached(frame)) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(this.acks);
      };
      this.waiters.add(check);
    });
  }
}
