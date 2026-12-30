// The ring of a step that is being done (SPEC.md chapter 5): the part of the step as a part of the way
// around.

export interface Ring {
  radius: number;
  /** The way around. */
  around: number;
  /** How much of it is drawn. */
  drawn: number;
}

/** A ring that is begun shows this much, so that it is seen. */
const LEAST = 0.06;

/** `part` from 0 to 1. A part nobody told is drawn as one that has just begun. */
export function ringOf(size: number, part?: number): Ring {
  const radius = size / 2 - 1.5;
  const around = 2 * Math.PI * radius;
  const known = part !== undefined && Number.isFinite(part) ? Math.min(1, part) : 0;
  return { radius, around, drawn: around * Math.max(LEAST, known) };
}
