// The lines of each of two versions (docs/canvas-timeline.md section 14): those round every place where
// the versions differ, with as many more of the file as there is room for, and the whole file. Pure:
// no React, no DOM.
import type { Comparison } from "../../../shared/app.ts";
import { compareTexts, type CodeLine } from "../../common/code/lines.ts";
import { around, type Shown } from "../../kit/around.ts";
import { placesOf } from "../../pro/start/calc/versions.ts";

const later = (number: number | null, start: number | undefined): number | null =>
  number === null ? null : number + (start ?? 1) - 1;

/** The lines of a version at each place against those of the project, with a gap between places. */
function linesAt(of: Pick<Comparison, "base" | "sides">, side: number): Shown[] {
  return placesOf(of).flatMap(({ base, sides }, i) => {
    const own = sides[side];
    const lines = compareTexts(base?.lines.join("\n") ?? "", own?.lines.join("\n") ?? "");
    const shown = lines.map((line) => ({
      ...line,
      before: later(line.before, base?.start),
      after: later(line.after, own?.start),
    }));
    return i > 0 && shown.length > 0 ? [null, ...shown] : shown;
  });
}

/** What a version changed at the places where they differ, with `context` lines round it. */
export function shortOf(
  of: Pick<Comparison, "base" | "sides">,
  side: number,
  context = 1,
): Shown[] {
  const lines = linesAt(of, side);
  const short = around(lines, context);
  // A version that left a place as it was has nothing changed there.
  return short.length > 0 ? short : lines;
}

/** All that is known of the places, where the host has no text of the whole version. */
export const placesAt = linesAt;

const nameOf = ({ sign, before, after }: CodeLine) => (sign === "-" ? `-${before}` : `${after}`);

/**
 * Where these lines stand in the whole file. Null when one of them is not there: then the text is not
 * that of the version, as with one that holds the work of several agents.
 */
export function placeIn(short: readonly Shown[], whole: readonly CodeLine[]): number[] | null {
  const at = new Map(whole.map((line, i) => [nameOf(line), i]));
  const places: number[] = [];
  for (const line of short) {
    if (line === null) continue;
    const place = at.get(nameOf(line));
    if (place === undefined || whole[place]!.text !== line.text) return null;
    places.push(place);
  }
  return places.length > 0 ? places : null;
}

/** Chosen lines of a file in its order, and a gap wherever some are left out between them. */
function pick(whole: readonly CodeLine[], chosen: ReadonlySet<number>): Shown[] {
  const order = [...chosen].sort((a, b) => a - b);
  return order.flatMap((at, i) =>
    i > 0 && order[i - 1] !== at - 1 ? [null, whole[at]!] : [whole[at]!],
  );
}

/** The same lines with more of the file above and below each of them, up to `room` rows. */
export function widened(
  short: readonly Shown[],
  whole: readonly CodeLine[],
  room: number,
): Shown[] {
  const places = placeIn(short, whole);
  if (places === null) return [...short];
  let shown = pick(whole, new Set(places));
  let chosen = new Set(places);
  for (;;) {
    const wider = new Set(
      [...chosen].flatMap((at) => [at - 1, at, at + 1]).filter((at) => whole[at] !== undefined),
    );
    const next = pick(whole, wider);
    if (wider.size === chosen.size || next.length > room) return shown;
    [shown, chosen] = [next, wider];
  }
}
