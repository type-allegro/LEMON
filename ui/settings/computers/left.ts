const SECOND = 1000;
const MINUTE = 60;

/** The time until an offer ends, by the second: `9:41`. It stands at `0:00` until the offer is gone. */
export function leftText(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / SECOND));
  return `${Math.floor(seconds / MINUTE)}:${String(seconds % MINUTE).padStart(2, "0")}`;
}
