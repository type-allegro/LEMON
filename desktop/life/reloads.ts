// How often a page that crashed is loaded again (docs/desktop.md section 16): three times a minute.
// One that crashes at once each time would take the whole computer. Pure.
const MOST = 3;
const MINUTE = 60_000;

export class Reloads {
  private times: number[] = [];

  /** The page crashed. How long to wait before it is loaded again, 0 for at once. */
  crashed(now: number): number {
    this.times = this.times.filter((at) => now - at < MINUTE);
    const first = this.times.at(-MOST);
    const at = first === undefined ? now : first + MINUTE;
    this.times.push(at);
    return at - now;
  }
}
