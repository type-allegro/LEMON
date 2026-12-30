// The canvas of Lite (docs/canvas-timeline.md section 12): the frame of the screen. It puts the
// parts in their places and nothing else. Each part reads what is drawn from ui/scene/ and what the
// person chose from state.ts, so no part is handed anything by another.
//
// What the parts agree on without the frame:
// - The world says how large it is with the width and the height of its own element; the board
//   measures it for fitting and for how far it moves.
// - A block of a step has `data-step` with the ID of the step, and the block of a feature
//   `data-feature`. The card of a step stands beside the block it finds so, and looks again when
//   `place` or `zoom` of the state change.
// - The room the board leaves to the panel is in measures.ts.
import { names } from "../base/names.ts";
import { LOOK } from "../kit/look.ts";
import { Toast } from "../kit/Toast.tsx";
import type { Scene } from "../scene/types.ts";
import { useScene } from "../scene/use.ts";
import { useNarrowWindow } from "../kit/narrow.ts";
import { useCommand } from "../state/keys.ts";
import { useView } from "../state/view.ts";
import { Starts } from "../timeline/Starts.tsx";
import { Apply } from "./apply/Apply.tsx";
import { Big } from "./big/Big.tsx";
import { Board } from "./board/Board.tsx";
import { levelOf } from "./board/moves.ts";
import { Levels } from "./levels/Levels.tsx";
import { Narrow } from "./narrow/Narrow.tsx";
import { Panel } from "./side/Panel.tsx";
import { StepCard } from "./side/StepCard.tsx";
import { useCanvas, type Page } from "./state.ts";
import { Two } from "./two/Two.tsx";
import { World } from "./world/World.tsx";
import "./tokens.css";
import "./canvas.css";

/** Opens a view about the request a card has just named (ui/cards/use.ts). */
function open(kind: Page["kind"]): void {
  const { request } = useView.getState();
  if (request !== null) useCanvas.getState().set({ page: { kind, request } });
}

/** Esc closes one thing at a time: a view, then the request that is shown wide (SPEC.md 13). */
function back(): void {
  const { page, wide, set } = useCanvas.getState();
  if (page !== null) set({ page: null });
  else if (wide !== null) set({ wide: null });
}
// It is offered from the first moment on, so that whatever opens later hears Esc before it.
const BACK = { keys: "Escape", run: back };

const featuresOf = (scene: Scene | null): number => scene?.features.length ?? 0;

/** The plan as the level of the zoom has it. A plan of five features or more has levels of its own. */
function Plan() {
  const features = useScene("waits", featuresOf);
  const level = levelOf(
    useCanvas((chosen) => chosen.zoom),
    features,
  );
  if (level === 100) return <World />;
  return level === 35 || level === 70 ? <Big level={level} /> : <Levels level={level} />;
}

function Shown() {
  const narrow = useNarrowWindow();
  const page = useCanvas((chosen) => chosen.page);
  useCommand("view.back", BACK);
  // A card has the way to a view only while the screen offers it, and none from inside a view.
  useCommand("compare", page === null ? { run: () => open("two") } : null);
  useCommand("apply", page === null ? { run: () => open("apply") } : null);
  // A view in the place of the board, the panel and the list.
  if (page?.kind === "two") return <Two />;
  if (page?.kind === "apply") return <Apply />;
  if (narrow) return <Narrow />;
  return (
    <>
      <Board>
        <Plan />
      </Board>
      <Panel />
      <StepCard />
    </>
  );
}

export default function Canvas() {
  return (
    <div className={names("cv", LOOK.canvas)}>
      <Shown />
      <Starts />
      <Toast />
    </div>
  );
}
