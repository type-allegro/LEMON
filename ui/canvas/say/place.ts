// Where the message bar stands (docs/inside.md section 3): in the place of the pill it grows from, and
// clear of the panel with the requests.
import { PANEL_ROOM } from "../measures.ts";

const WIDEST = 560;
/** Narrower than this it takes the place of the pill of the zoom too. */
const LEAST = 480;
/** Where the pill of the zoom begins, and where it is over in every width of the window. */
const EDGE = 36;
const BESIDE = 300;

/** `pill` is where the pill of the conversation begins on a board of this width. */
export function barAt(width: number, pill: number): { left: number; width: number } {
  const free = Math.max(0, width - PANEL_ROOM);
  if (pill > EDGE && free - BESIDE >= LEAST) {
    const left = Math.max(BESIDE, Math.min(pill, free - WIDEST));
    return { left, width: Math.min(WIDEST, free - left) };
  }
  return { left: EDGE, width: Math.min(WIDEST, Math.max(0, free - EDGE)) };
}
