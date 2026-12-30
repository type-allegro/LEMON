// The room a tab has, and how wide a text gets in it: both are known before anything is drawn, so a
// name stands where it fits at once.
import { useLayoutEffect, useState } from "react";

export interface Room {
  width: number;
  height: number;
}

/** The room inside an element, without its scroll bar. Null until it is there. */
export function useRoom(element: HTMLElement | null): Room | null {
  const [room, setRoom] = useState<Room | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const read = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setRoom((now) => (now?.width === width && now.height === height ? now : { width, height }));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return room;
}

let brush: CanvasRenderingContext2D | null | undefined;
const known = new Map<string, number>();
/** The names of days that were left are not kept for ever. */
const MOST = 2000;

/** The width of a text in one line, in px. The tabs write names in 600 of this family. */
export function widthOf(text: string, size = 14): number {
  const key = `${size} ${text}`;
  const before = known.get(key);
  if (before !== undefined) return before;
  if (brush === undefined) brush = document.createElement("canvas").getContext("2d");
  if (brush) brush.font = `600 ${size}px "Pretendard Variable", Pretendard`;
  const width = brush?.measureText(text).width ?? 0;
  if (known.size >= MOST) known.clear();
  known.set(key, width);
  return width;
}
