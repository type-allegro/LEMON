// Which of the two looks a part is drawn in (docs/canvas-timeline.md section 10). The class gives the
// colours and the fonts of tokens.css to everything below it.
import "./tokens.css";
import "./bar.css";

export const LOOK = { canvas: "kit-lite", timeline: "kit-pro" } as const;
export type Look = keyof typeof LOOK;
