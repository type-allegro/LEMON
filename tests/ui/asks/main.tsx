// The window with the requests at the place and the width the drafts have them, and an empty map
// beside them. It is not part of the product: Lite and Pro put the requests into their own panels.
// `#dialog` in the address: a workbench offers its dialog for a result.
import { createRoot } from "react-dom/client";
import { create } from "zustand";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { App } from "../../../ui/App.tsx";
import { announce } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { Fold, Region, Tabs } from "../../../ui/base/index.ts";
import { onEvent } from "../../../ui/bridge.ts";
import { Requests } from "../../../ui/common/asks/index.tsx";
import { t } from "../../../ui/l10n/index.ts";
import { useLanguage } from "../../../ui/l10n/react.ts";
import { startData, useData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys, useCommand } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { startTelling } from "../../../ui/state/tell.ts";
import { useView } from "../../../ui/state/view.ts";
import "./page.css";

/** What a test may change: the panel is closed, a dialog was opened. */
export const usePage = create<{ panel: boolean; dialogs: number }>(() => ({
  panel: true,
  dialogs: 0,
}));

/** The words of this page alone. The product has its catalog. */
function useWords() {
  const isKorean = useLanguage() === "ko";
  return (english: string, korean: string) => (isKorean ? korean : english);
}

function Map() {
  const L = useWords();
  useCommand("focus.map", {
    run: () => document.querySelector<HTMLElement>("#map")?.focus(),
  });
  return (
    <Region label={L("Map", "맵")} className="page-map">
      <button type="button" id="map">
        {L("Step", "단계")}
      </button>
    </Region>
  );
}

function useRequests() {
  return useData((data) => data.requests);
}

function Lite() {
  const L = useWords();
  const requests = useRequests();
  const isOpen = usePage(({ panel }) => panel) && requests.length > 0;
  return (
    <div className="page page-lite">
      <Map />
      {isOpen && (
        <Region label={L("Requests", "요청")} className="page-side">
          <Requests requests={requests} size="lite" />
        </Region>
      )}
    </div>
  );
}

function Dialog() {
  useCommand("apply", {
    run: () => usePage.setState(({ dialogs }) => ({ dialogs: dialogs + 1 })),
  });
  return null;
}

function Pro() {
  const L = useWords();
  const requests = useRequests();
  const isOpen = usePage(({ panel }) => panel);
  const waiting = requests.filter(({ state }) => state === "open").length;
  return (
    <div className="page page-pro">
      <Map />
      {location.hash === "#dialog" && <Dialog />}
      <Region label={t("app.panel.side")} className="page-side">
        <Tabs
          name="side"
          label={L("Side", "옆")}
          value="requests"
          onChoose={() => {}}
          tabs={[
            { id: "requests", text: L("Requests", "요청"), waiting },
            { id: "properties", text: L("Properties", "속성") },
          ]}
        />
        {isOpen && <Requests requests={requests} size="pro" />}
        <Fold title={L("Finished today", "오늘 끝남")} end={3} open={false} onOpen={() => {}} />
      </Region>
    </div>
  );
}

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
  <App screens={{ lite: Lite, pro: Pro, setup: Nothing, settings: Nothing }} />,
);
