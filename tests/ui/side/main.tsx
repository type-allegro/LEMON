// The panel and the card of a step beside a plain board: a block for each step, as the board of the app
// has them (`data-step`). It is not part of the product. A test reads and changes the state through
// `useCanvas`, `useTimeline` and `useView` of the window.
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names, Region } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { Panel } from "../../../ui/canvas/side/Panel.tsx";
import { StepCard } from "../../../ui/canvas/side/StepCard.tsx";
import { useCanvas } from "../../../ui/canvas/state.ts";
import { LOOK } from "../../../ui/kit/look.ts";
import { useScene } from "../../../ui/scene/use.ts";
import { startData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { useView } from "../../../ui/state/view.ts";
import { useTimeline } from "../../../ui/timeline/state.ts";
import "../../../ui/canvas/canvas.css";
import "./page.css";

// The colours of the frame, where it has some of its own.
import.meta.glob("../../../ui/canvas/tokens.css", { eager: true });

const NONE: readonly never[] = [];
const COLUMNS = 5;

function Blocks() {
  const steps = useScene("waits", (scene) => scene?.steps ?? NONE);
  const { place, step, zoom, set } = useCanvas();
  // Seen from far there are no steps.
  if (zoom === 25) return null;
  return (
    <div
      className="page-world"
      style={{ transform: `translate(${place?.x ?? 0}px, ${place?.y ?? 0}px)` }}
    >
      {steps.map(({ id, name }, i) => (
        <button
          key={id}
          type="button"
          data-step={id}
          style={{ left: 30 + (i % COLUMNS) * 200, top: 40 + Math.floor(i / COLUMNS) * 150 }}
          onClick={() => set({ step: step === id ? null : id })}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

const Canvas = () => (
  <div className={names("cv", LOOK.canvas)}>
    <Region label="Board">
      <Blocks />
    </Region>
    <Panel />
    <StepCard />
  </div>
);
const Nothing = () => null;

startLook();
startData();
startTelling(announce);
startKeys();
listen();
const settled = new Promise<void>((resolve) => {
  onEvent((event) => event.type === "agents" && resolve());
});
await Promise.all([loadFonts(), settled]);
Object.assign(window, { useCanvas, useTimeline, useView });
createRoot(document.getElementById("root") as HTMLElement).render(
  <App
    screens={{ lite: Canvas, canvas: Canvas, pro: Nothing, setup: Nothing, settings: Nothing }}
  />,
);
