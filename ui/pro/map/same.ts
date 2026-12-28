// Whether two answers of the calculations say the same. They are made anew each time, and what says
// the same as before is not drawn again (docs/desktop.md section 17).
import type { FileMark, Marks } from "./calc/types.ts";

/** Plain values, lists and objects with the same content. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((one, i) => same(one, b[i]));
  if (Object.getPrototypeOf(a) !== Object.prototype) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => same(x[key], y[key]));
}

/** The new marks with the old one of every file that shows the same, and the old ones when all do. */
export function steady(before: Marks | null, now: ReadonlyMap<string, FileMark>): Marks {
  if (!before) return now;
  let kept = 0;
  const out = new Map<string, FileMark>();
  for (const [path, mark] of now) {
    const old = before.get(path);
    const stays = old !== undefined && same(old, mark);
    if (stays) kept++;
    out.set(path, stays ? old : mark);
  }
  return kept === before.size && kept === now.size ? before : out;
}

/** Whether every field is the very same value. */
export function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}
