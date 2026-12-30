// The clips that began in one stretch of time (columns.ts).
import { memo } from "react";
import { Clip } from "./Clip.tsx";
import { covers } from "./covers.ts";
import { partOf, type Column as Of } from "./columns.ts";
import type { Piece } from "./pieces.ts";
import { MINUTE } from "./seen.ts";

/** A clip and where it stands. */
export interface Standing {
  piece: Piece;
  top: number;
  /** In the wide board: what is in the row above a clip that waits, whose name stands over it. */
  above: readonly Piece[] | null;
}

export interface ColumnProps {
  column: Of<Standing>;
  /** The scale its names and patterns are made for: the last one, or one of just before. */
  perMs: number;
  height: number;
  /** What is seen, null for an edge that nothing of the column reaches. */
  from: number | null;
  to: number | null;
  /** Until then goes on what has no end; 0 when the column has nothing like it. */
  heard: number;
  /** What began from then on is pale, null for nothing. */
  pale: number | null;
  /** The step that is open. */
  chosen: string | null;
  isWide: boolean;
  /** The board is being moved: what comes in next stands there already. */
  isMoving: boolean;
}

/** A clip is so wide at least, and so much is free behind it. */
const LEAST_WIDTH = 3;
const FREE = 2;
const A_SECOND = MINUTE / 60;

export const Column = memo(function Column(props: ColumnProps) {
  const { column, perMs, height, from, to, heard, pale, chosen, isWide, isMoving } = props;
  const isChosen = ({ step, look }: Piece) =>
    chosen !== null && step === chosen && look !== "ahead";
  const placeOf = (time: number) => (time - column.from) * perMs;
  return (
    <>
      {column.items.map(({ piece, top, above }) => {
        const end = piece.to ?? heard;
        const isPoint = piece.look === "end";
        const isIn =
          (from === null || (isPoint ? piece.from >= from : end > from)) &&
          (to === null || piece.from < to);
        if (!isIn && !isMoving) return null;
        // A clip out of sight is drawn as a whole, and is not another one until it comes in.
        const begin = isIn && from !== null ? Math.max(piece.from, from) : piece.from;
        const until = isIn && to !== null ? Math.min(end, to) : end;
        const width = Math.max(LEAST_WIDTH, (until - begin) * perMs - FREE);
        const near = above?.map((one): [number, number] => [
          placeOf(one.from),
          placeOf(one.to ?? heard),
        ]);
        return (
          <Clip
            key={piece.id}
            {...{ piece, top, width, height, perMs, isWide }}
            left={partOf(begin - column.from)}
            share={partOf(until - begin)}
            from={begin}
            now={end}
            isCut={isIn && to !== null && end > to + A_SECOND}
            isPale={pale !== null && piece.from >= pale}
            isChosen={isChosen(piece)}
            flag={near ? covers(piece.name, placeOf(begin), width, near) : null}
          />
        );
      })}
    </>
  );
});
