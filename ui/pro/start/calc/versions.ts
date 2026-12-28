// What the table with the versions of a file shows (docs/desktop.md sections 7.14 and 12.10). Pure: no
// React, no DOM.
import type { Comparison, Shown, Version } from "../../../../shared/app.ts";

export type Place = Version["places"][number];

/** Whether the versions answer an example differently: that is what waits for the person. */
export function differ(sides: readonly (Shown | null)[]): boolean {
  const known = sides.filter((side) => side !== null);
  return known.some(({ text, ok }) => text !== known[0]?.text || ok !== known[0]?.ok);
}

/** The line of the project that the versions changed: what it returns when that is all it does. */
export function changedLine(
  base: Place | undefined,
  sides: readonly (Place | undefined)[],
): string | null {
  const kept = new Set(sides.flatMap((side) => side?.lines.map((line) => line.trim()) ?? []));
  const lines = (base?.lines ?? []).map((line) => line.trim()).filter((line) => line !== "");
  const line = lines.find((one) => !kept.has(one)) ?? lines[0] ?? null;
  return line?.replace(/^return\s+(.+?);?$/, "$1") ?? null;
}

/** The same place of the project and of each version in one row. */
export const placesOf = ({
  base,
  sides,
}: Pick<Comparison, "base" | "sides">): {
  base: Place | undefined;
  sides: (Place | undefined)[];
}[] =>
  Array.from(
    { length: Math.max(base.places.length, ...sides.map(({ places }) => places.length)) },
    (_, i) => ({ base: base.places[i], sides: sides.map(({ places }) => places[i]) }),
  );

/** Which of the files this one is, counted from 1, and those beside it. */
export function neighbours(files: Comparison["files"], path: string) {
  const at = files.findIndex((file) => file.path === path);
  return {
    place: at + 1,
    before: files[at - 1]?.path ?? null,
    after: files[at + 1]?.path ?? null,
  };
}
