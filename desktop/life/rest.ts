// The memory of the window's program while nothing happens (docs/desktop.md chapter 17). Its beats leave
// a little behind each second. V8 collects that only when its heap is full, which takes a program at
// rest many hours, and it grows until then. So it is collected now and then, while nothing goes on.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** Nothing came from the host or the person for this long. */
const QUIET_MS = 60_000;
const EVERY_MS = 10 * 60_000;

/** What collects everything that the program does not hold any more, which takes some milliseconds. */
export function collector(): () => void {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  setFlagsFromString("--no-expose-gc");
  return () => collect();
}

export class Rest {
  private stirred = Date.now();
  private readonly collect: () => void;

  constructor(collect: () => void) {
    this.collect = collect;
    this.wait(EVERY_MS);
  }

  /** Something goes on. */
  stir(): void {
    this.stirred = Date.now();
  }

  private wait(ms: number): void {
    setTimeout(() => this.look(), ms).unref();
  }

  private look(): void {
    const left = this.stirred + QUIET_MS - Date.now();
    if (left > 0) return this.wait(left);
    this.collect();
    this.wait(EVERY_MS);
  }
}
