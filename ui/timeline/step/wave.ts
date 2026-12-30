// The pattern in a clip (SPEC.md 8.2): it says what was done. Pure: the path of one stroke.
import type { Part } from "../../scene/clips.ts";

export interface Wave {
  d: string;
  stroke: number;
  round: boolean;
}

/** The px from one mark to the next: a bar of an edit, a dot, a dash, a bar of a check. */
const EVERY = { bar: 4, dot: 7, dash: 12, check: 6 } as const;
/** The least height of a bar, and what its round ends add to it. */
const LEAST = 2.5;
const ENDS = 2.4;
/** The height of the bars of a command and of a measurement, as a share of the clip. */
const LOW = 0.5;

const marks = (width: number, every: number) => [...Array(Math.floor(width / every)).keys()];
const px = (value: number) => value.toFixed(1);

/**
 * How high the bar of an edit is at a moment, 0 to 1: as high as the lines that this edit changed, of
 * the `most` one edit of the step changed. Each edit rises and falls, so that two of them are two.
 */
export function heightAt(
  { edits, from }: Pick<Part, "edits" | "from">,
  to: number,
  time: number,
  most: number,
): number {
  const at = edits.findLastIndex((edit) => edit.at <= time);
  const edit = edits[Math.max(at, 0)];
  if (!edit || most <= 0) return 0;
  const begin = at <= 0 ? from : edit.at;
  const end = edits[Math.max(at, 0) + 1]?.at ?? to;
  const share = end > begin ? Math.min(1, Math.max(0, (time - begin) / (end - begin))) : 0.5;
  return Math.sqrt(edit.lines / most) * (0.45 + 0.55 * Math.sin(Math.PI * share));
}

/** `to`: where the part ends, or now. Null when the part is too narrow for a mark. */
export function waveOf(
  part: Part,
  to: number,
  width: number,
  height: number,
  most: number,
): Wave | null {
  const middle = height / 2;
  const { kind } = part;
  const of = (d: string[], stroke: number, round: boolean) =>
    d.length === 0 ? null : { d: d.join(""), stroke, round };
  if (kind === "read")
    return of(
      marks(width, EVERY.dot).map((i) => `M${i * EVERY.dot + 3} ${middle}h.01`),
      2.6,
      true,
    );
  if (kind === "plan")
    return of(
      marks(width, EVERY.dash).map((i) => `M${i * EVERY.dash + 1} ${middle}h8`),
      3,
      false,
    );
  if (kind === "check")
    return of(
      marks(width, EVERY.check).map(
        (i) => `M${i * EVERY.check + 2.5} ${px(height * 0.2)}V${px(height * 0.8)}`,
      ),
      3,
      false,
    );
  const perPx = (to - part.from) / Math.max(width, 1);
  return of(
    marks(width, EVERY.bar).map((i) => {
      const x = i * EVERY.bar + 2.2;
      const share = kind === "edit" ? heightAt(part, to, part.from + x * perPx, most) : LOW;
      const tall = Math.max(LEAST, Math.min(1, share) * height * 0.96) - ENDS;
      return `M${x} ${px((height - tall) / 2)}v${px(Math.max(0.1, tall))}`;
    }),
    ENDS,
    true,
  );
}
