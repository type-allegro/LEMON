// Lite (docs/desktop.md chapter 11): the map of the plan, and the requests beside it. Nothing else.
import { useMemo, useState } from "react";
import { Region } from "../base/Pane.tsx";
import { SlidePanel } from "../base/SlidePanel.tsx";
import { ShowLoaded } from "../base/Loaded.tsx";
import { Requests } from "../common/asks/index.tsx";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { loadAgain, useData } from "../state/data.ts";
import { useHostReady } from "../state/shell.ts";
import { MapView } from "./Map.tsx";
import { Narrow } from "./Narrow.tsx";
import { Start } from "./Start.tsx";
import { useSize, useWork } from "./work.ts";
import "./Lite.css";

/** Below this the features are a list (11.8). */
const NARROW = 760;

/**
 * Only that the state is on its way is said here, and only while a host is there to send it. That it
 * starts, why it does not come, and `Try again` stand in the line at the top of the window (14.1),
 * which is there in both modes.
 */
const LOADING = {
  state: "loading",
  data: null,
  problem: null,
  asking: true,
  again: loadAgain,
} as const;

function Screen({ size }: { size: { width: number; height: number } }) {
  const work = useWork();
  const all = useData((data) => data.requests);
  // The oldest first; one that was answered elsewhere stays a moment to say how (7.12).
  const requests = useMemo(() => [...all].sort((a, b) => a.at - b.at), [all]);
  const asks = <Requests requests={requests} size="lite" />;
  const isOpen = requests.length > 0;
  if (size.width < NARROW)
    return (
      <>
        <Narrow work={work} />
        {isOpen && (
          <Region label={t("lite.requests")} className="lite-asks">
            {asks}
          </Region>
        )}
      </>
    );
  return (
    <>
      <MapView work={work} size={size} panel={isOpen} />
      <SlidePanel open={isOpen} label={t("lite.requests")} className="lite-panel">
        {asks}
      </SlidePanel>
    </>
  );
}

export default function Lite() {
  useLanguage();
  const [element, setElement] = useState<HTMLElement | null>(null);
  const size = useSize(element);
  const state = useData((data) => data.state);
  const isEmpty = useData((data) => data.projects.length === 0);
  const comes = useHostReady();
  return (
    <div ref={setElement} className="lite">
      {state !== "ready" ? (
        <div className="lite-bare">
          {state === "loading" && comes && (
            <ShowLoaded of={LOADING} empty={null}>
              {() => null}
            </ShowLoaded>
          )}
        </div>
      ) : isEmpty ? (
        <Start />
      ) : (
        size && <Screen size={size} />
      )}
    </div>
  );
}
