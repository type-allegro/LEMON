// The whole of a large plan in the lower right corner (SPEC.md 7.5 of the reference): each feature as a
// bar in the colour of its state. A press shows the plan at 70 % with that place in the middle. It is
// made for the pointer; the keys have the blocks of the plan itself.
import { useMemo, useRef, type PointerEvent } from "react";
import { names } from "../../base/names.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useCanvas } from "../state.ts";
import type { Point } from "../world/paths.ts";
import { useFeatures } from "./Big.tsx";
import { boxesOf, type BigLevel } from "./boxes.ts";
import { edgeOf, placeFor, seenOf, type Room } from "./map.ts";
import { placesOf } from "./places.ts";
import { isLive } from "./shown.ts";
import "./big.css";

export interface SmallMapProps {
  level: BigLevel;
  /** Where the plan stands on the board, and the part of the board that nothing covers. */
  at: Point;
  room: Room;
}

export function SmallMap({ level, at, room }: SmallMapProps) {
  useLanguage();
  const features = useFeatures();
  const drawing = useRef<SVGSVGElement>(null);
  const set = useCanvas((canvas) => canvas.set);
  const { near, blocks } = useMemo(() => {
    const live = new Set(features.filter(isLive).map(({ id }) => id));
    const places = placesOf(features);
    return {
      near: boxesOf(places, 70, (id) => live.has(id)).blocks,
      blocks: boxesOf(places, level, (id) => live.has(id)).blocks,
    };
  }, [features, level]);
  const edge = edgeOf(near.values());
  if (!edge) return null;
  const seen = seenOf(blocks.values(), edge, level, at, room);

  const go = ({ clientX, clientY }: PointerEvent) => {
    const to = drawing.current?.getScreenCTM()?.inverse();
    if (!to) return;
    const { x, y } = new DOMPoint(clientX, clientY).matrixTransform(to);
    set({ zoom: 70, place: placeFor({ x, y }, near.values(), room), step: null });
  };
  // A drawing takes a press only where something is drawn, so the element around it takes them all.
  return (
    <div
      className="cv-b-map"
      role="img"
      aria-label={t("canvas.big.map")}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        go(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) go(event);
      }}
    >
      <svg ref={drawing} viewBox={`${edge.x} ${edge.y} ${edge.w} ${edge.h}`}>
        {features.map((feature) => {
          const { x, y, w, h } = near.get(feature.id)!;
          const agent = feature.isWorked && feature.agents[0];
          return (
            <rect
              key={feature.id}
              className={names(`cv-b-map-${feature.look}`, agent && `kit-of-${agent}`)}
              {...{ x, y, width: w, height: h, rx: 10 }}
            />
          );
        })}
        {seen && (
          <rect
            className="cv-b-seen"
            {...{ x: seen.x, y: seen.y, width: seen.w, height: seen.h, rx: 14 }}
          />
        )}
      </svg>
    </div>
  );
}
