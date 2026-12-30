// The commands of one step alone, in the look of the mode: that of the canvas in Lite and that of the
// timeline in Pro. It is not part of the product. The hash has the width: `#280`.
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names, Region } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { LOOK, type Look } from "../../../ui/kit/index.ts";
import "../../../ui/kit/tokens.css";
import { Commands } from "../../../ui/output/index.ts";
import { useStepEvents } from "../../../ui/scene/use.ts";
import { startData, useData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { useView } from "../../../ui/state/view.ts";
import { STEP } from "./commands.ts";
import "./page.css";

const width = Number(window.location.hash.slice(1)) || 360;

function Page({ look }: { look: Look }) {
  const project = useView((view) => view.project);
  const calls = useData((data) => data.calls);
  const events = useStepEvents(STEP);
  return (
    <Region label="Page" className={names("page-out", LOOK[look])}>
      <div style={{ width }}>
        <h2>A step</h2>
        <Commands look={look} most={6} {...{ project, events, calls }} />
      </div>
    </Region>
  );
}
const Canvas = () => <Page look="canvas" />;
const Timeline = () => <Page look="timeline" />;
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
createRoot(document.getElementById("root") as HTMLElement).render(
  <App
    screens={{
      ...{ lite: Canvas, canvas: Canvas, pro: Timeline, timeline: Timeline },
      ...{ setup: Nothing, settings: Nothing },
    }}
  />,
);
