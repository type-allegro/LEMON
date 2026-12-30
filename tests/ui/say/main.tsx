// The field and the buttons of each conversation of the project on screen, in the look of the mode:
// that of the canvas in Lite and that of the timeline in Pro. It is not part of the product.
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names, Region } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { agentName, LOOK, type Look } from "../../../ui/kit/index.ts";
import { Composer, Controls, Marks } from "../../../ui/say/index.ts";
import { startData, useData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { useView } from "../../../ui/state/view.ts";
import "./page.css";

/** `#past`: the project stands at an earlier moment. */
const isPast = window.location.hash === "#past";

function Page({ look }: { look: Look }) {
  const project = useView((view) => view.project);
  const calls = useData((data) => data.calls).filter((call) => call.project === project);
  return (
    <Region label="Page" className={names("page-say", LOOK[look])}>
      {calls.map((call) => (
        <section key={call.id} data-call={call.id} aria-label={call.title}>
          <header>
            <b>{agentName(call.agent, true)}</b>
            <Marks call={call} />
          </header>
          <Composer
            call={call}
            look={look}
            isPast={isPast}
            end={<Controls call={call} look={look} small isBesideField={!isPast} />}
          />
          <Controls call={call} look={look} />
        </section>
      ))}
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
Object.assign(window, { useView });
createRoot(document.getElementById("root") as HTMLElement).render(
  <App
    screens={{
      ...{ lite: Canvas, canvas: Canvas, pro: Timeline, timeline: Timeline },
      ...{ setup: Nothing, settings: Nothing },
    }}
  />,
);
