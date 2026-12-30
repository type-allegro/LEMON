// The cards alone, in a panel of the canvas (306 or 424 px) and in a column of the timeline (420 px).
// It is not part of the product: the canvas and the timeline put the cards into their own places.
// In the address: `#wide` begins with the wide panel, `#ways` offers the pages a screen may have, and
// `#one`, `#bare`, `#low`, `#tight-low` and `#tight-lowest` are the other forms of the cards.
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { names, Region } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { Cards } from "../../../ui/cards/index.tsx";
import { LOOK, type Look } from "../../../ui/kit/look.ts";
import { useLanguage } from "../../../ui/l10n/react.ts";
import { startData, useData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys, useCommand } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { useView } from "../../../ui/state/view.ts";
import "./page.css";

const words = location.hash.slice(1).split(",");
const has = (word: string) => words.includes(word);
const shape = has("bare") ? "bare" : has("low") ? "low" : "full";
const tight = has("tight-low") ? "low" : has("tight-lowest") ? "lowest" : null;

/** What a test may change and read: the panel is closed or wide, a page was opened for a request. */
export const usePage = create<{ panel: boolean; wide: boolean; opened: string[] }>(() => ({
  panel: true,
  wide: has("wide"),
  opened: [],
}));

/** The pages of a screen that show more of a request. Each notes which one it was opened for. */
function Ways() {
  const open = (page: string) => () =>
    usePage.setState(({ opened }) => ({
      opened: [...opened, `${page} ${useView.getState().request}`],
    }));
  useCommand("compare", { run: open("compare") });
  useCommand("apply", { run: open("apply") });
  useCommand("ask", { run: open("ask") });
  useCommand("wide", { run: () => usePage.setState(({ wide }) => ({ wide: !wide })) });
  return null;
}

function Screen({ look }: { look: Look }) {
  const isKorean = useLanguage() === "ko";
  const requests = useData((data) => data.requests);
  const { panel, wide } = usePage();
  useCommand("focus.map", {
    run: () => document.querySelector<HTMLElement>("#map")?.focus(),
  });
  return (
    <div className={names("page", LOOK[look])}>
      <Region label={isKorean ? "맵" : "Map"} className="page-map">
        <button type="button" id="map">
          {isKorean ? "단계" : "Step"}
        </button>
      </Region>
      {has("ways") && <Ways />}
      {panel && requests.length > 0 && (
        <Region
          label={isKorean ? "요청" : "Requests"}
          className={names(
            "page-side",
            wide && "page-wide",
            has("one") && "page-sheet",
            shape !== "full" && `page-${shape}`,
          )}
        >
          <Cards
            requests={requests}
            look={look}
            wide={wide}
            one={has("one")}
            shape={shape}
            tight={tight}
          />
        </Region>
      )}
    </div>
  );
}
const Canvas = () => <Screen look="canvas" />;
const Timeline = () => <Screen look="timeline" />;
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
Object.assign(window, { usePage, useView });
createRoot(document.getElementById("root") as HTMLElement).render(
  <App screens={{ lite: Canvas, pro: Timeline, setup: Nothing, settings: Nothing }} />,
);
