// A conversation without a plan (docs/desktop.md 8.7): the instructions so far on one line, and the
// current one. There is no goal, no percentage and nothing ahead, because nobody said what comes.
import {
  EDGE,
  FIRST_LINE,
  LEAST_EDGE,
  LEAST_SCALE,
  SMALL,
  TALL,
  TRUNK_TOP,
  TRUNK_X,
  WIDTH,
  clamp,
  free as room,
} from "./shape.ts";
import type { Block, Layout, Line, View } from "./shape.ts";

const GAP = { least: 40, most: 120 };
const FOOT = 60;

/** One instruction of the person and what came of it. */
export interface Turn {
  id: string;
  state: "done" | "doing" | "waiting";
  /** How far it is, 0 to 1; null when nobody said. */
  share: number | null;
  /** The conversation. */
  owners: readonly string[];
}

/** The places of the way so far. Beyond the width it goes on to the right (`follow`). */
export function free(
  turns: readonly Turn[],
  view: Pick<View, "width" | "height" | "panel">,
): Layout {
  const width = room(view);
  const gaps = Math.max(0, turns.length - 1);
  const least = EDGE + turns.length * WIDTH + gaps * GAP.least;
  const bottom = FIRST_LINE + TALL / 2;
  const fit = Math.min(
    1,
    Math.max(1, width - LEAST_EDGE) / least,
    Math.max(1, view.height - FOOT) / bottom,
  );
  const scale = Math.max(LEAST_SCALE, fit);
  const rest = (width / scale - 2 * EDGE - turns.length * WIDTH) / Math.max(1, gaps);
  const pitch = WIDTH + Math.floor(clamp(rest, GAP.least, GAP.most));

  const blocks = turns.map((turn, i): Block => {
    const height = turn.state === "done" ? SMALL : TALL;
    return {
      id: turn.id,
      x: EDGE + i * pitch,
      y: FIRST_LINE - height / 2,
      width: WIDTH,
      height,
      look: turn.state,
      share: turn.state === "done" ? 1 : clamp(turn.share ?? 0, 0, 1),
      fresh: false,
      later: false,
      opened: false,
      owners: turn.owners,
      shown: 1,
    };
  });
  const lines = blocks.map((block, i): Line => {
    const end = { x: block.x, y: FIRST_LINE };
    const from = blocks[i - 1];
    const points = from
      ? [{ x: from.x + WIDTH, y: FIRST_LINE }, end]
      : [{ x: TRUNK_X, y: TRUNK_TOP }, { x: TRUNK_X, y: FIRST_LINE }, end];
    return { from: from?.id ?? null, to: block.id, points, gone: true, shown: 1 };
  });
  return {
    kind: "free",
    scale,
    fit,
    width: turns.length ? blocks.at(-1)!.x + WIDTH : TRUNK_X,
    height: bottom,
    blocks,
    headings: [],
    reasons: [],
    lines,
    trunk: turns.length ? { x: TRUNK_X, top: TRUNK_TOP, bottom: FIRST_LINE } : null,
    goal: null,
    rows: new Map(),
  };
}
