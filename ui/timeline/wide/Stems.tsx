// The lines from the cards to their pieces on the board (SPEC.md 8.3). The board draws them with itself,
// so they follow a piece in the picture in which it moves. Nobody hears of them and nothing is pressed
// on them.
import { useCallback, useSyncExternalStore } from "react";
import { rounded } from "../../canvas/apply/wires.ts";
import type { Scene, SceneStep } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import type { Placed } from "../board/Board.tsx";
import type { Piece } from "../board/pieces.ts";
import { ASKS, startOf } from "./places.ts";
import { waysOf, type Box, type Goal } from "./ways.ts";

/** What a card is about: a request by its ID, the plan that waits, or how the plan changed. */
export type Subject = { is: "request"; id: string } | { is: "plan" } | { is: "changed" } | null;

export interface StemsProps {
  subjects: readonly Subject[];
  /** The cards, from the left. */
  boxes: readonly Box[];
  /** When it is now, and when something was heard last. */
  now: number;
  heard: number;
  /** Where the board begins below the upper edge of the view. */
  board: number;
  keep: readonly Box[];
}

const CORNER = 5;
const DOT = 4;

/** Of the steps that are not done the one that begins first, in the order of the plan. */
function firstOf({ steps, end }: Scene, isMeant: (step: SceneStep) => boolean): string | null {
  let first: { id: string; begin: number } | null = null;
  for (const step of steps) {
    const begin = end?.steps[step.id]?.begin ?? null;
    if (begin === null || !isMeant(step)) continue;
    if (first === null || begin < first.begin) first = { id: step.id, begin };
  }
  return first?.id ?? null;
}

const goalsOf = (scene: Scene | null) =>
  scene && {
    requests: scene.requests.map(({ id, number, step, holds }) => ({ id, number, step, holds })),
    todo: firstOf(scene, ({ look }) => look === "todo"),
    // One of them can have begun already: its rest is expected.
    added: firstOf(scene, ({ id }) => scene.changed?.added.some((one) => one.id === id) ?? false),
  };

/** How far the rows are scrolled in their box. */
function useScrolled(rows: HTMLElement | null): number {
  const watch = useCallback(
    (tell: () => void) => {
      rows?.addEventListener("scroll", tell, { passive: true });
      return () => rows?.removeEventListener("scroll", tell);
    },
    [rows],
  );
  return useSyncExternalStore(watch, () => rows?.scrollTop ?? 0);
}

export function Stems({
  subjects,
  boxes,
  now,
  heard,
  board,
  keep,
  scale,
  top,
  row,
  pieces,
  rows,
}: StemsProps & Placed) {
  const goals = useScene("events", goalsOf);
  const scrolled = useScrolled(rows);
  if (!goals || !rows) return null;
  const right = scale.x + scale.width;
  const within = (place: number) => Math.min(right, Math.max(scale.x, place));

  const pieceOf = (subject: Subject): Piece | undefined => {
    const find = (is: (piece: Piece) => boolean) => pieces.find(({ piece }) => is(piece))?.piece;
    if (subject === null) return undefined;
    if (subject.is !== "request") {
      const step = subject.is === "plan" ? goals.todo : goals.added;
      return step === null
        ? undefined
        : find((piece) => piece.look === "ahead" && piece.step === step);
    }
    const request = goals.requests.find(({ id }) => id === subject.id);
    if (!request?.holds) return undefined;
    // Two requests at one step wait in one piece, which has the number of the older one.
    return (
      find((piece) => piece.look === "asks" && piece.number === request.number) ??
      find((piece) => piece.look === "asks" && piece.step === request.step)
    );
  };
  const goalOf = (subject: Subject): Goal | null => {
    const piece = pieceOf(subject);
    if (!subject || !piece) return null;
    const lane = pieces.find((one) => one.piece === piece)!.top;
    const below = lane - scrolled + row / 2;
    if (below < 0 || below > rows.clientHeight) return null;
    const y = board + top + below;
    if (subject.is === "request")
      return { about: "asks", x: within(scale.at(piece.to ?? heard)), y };
    return { about: subject.is, x: within(scale.at(piece.from)), y };
  };

  const ways = waysOf({
    cards: boxes.map((box, i) => ({ box, goal: goalOf(subjects[i] ?? null) })),
    now: within(scale.at(now)),
    begin: scale.x,
    scale: board,
    keep,
  });
  return (
    <svg className="tl-wide-stems" style={{ top: -board }} aria-hidden="true">
      {ways.map((way, i) => {
        const subject = subjects[i];
        if (!way || !subject) return null;
        const [x, y] = way.at(-1)!;
        const isGrey = subject.is === "changed";
        return (
          <g
            key={subject.is === "request" ? subject.id : subject.is}
            className={isGrey ? "tl-wide-stem-grey" : undefined}
            data-stem={subject.is === "request" ? subject.id : subject.is}
          >
            <path d={rounded(way, CORNER)} />
            {!isGrey && <circle cx={x} cy={y} r={DOT} />}
          </g>
        );
      })}
    </svg>
  );
}

/** The place of each card, from the left. */
export const boxesOf = (x: number, width: number, heights: readonly number[]): Box[] =>
  heights.map((height, i) => ({ x: startOf(x, width, i), y: ASKS, width, height }));
