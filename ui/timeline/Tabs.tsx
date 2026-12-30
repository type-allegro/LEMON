// The four tabs of the timeline: in the middle of the title bar, and in a narrow window at its lower
// edge with their icons (docs/canvas-timeline.md section 2, SPEC.md chapter 12). There the conversation
// stands beside them, which a wide window has in its right column (docs/inside.md section 3).
import { Drawn } from "../kit/Drawn.tsx";
import { KitIcon, type KitIconName } from "../kit/index.ts";
import { useNarrowWindow } from "../kit/narrow.ts";
import { formatNumber, t, type Key } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { BALLOON } from "../say/balloon.ts";
import { usePastScene, useScene } from "../scene/use.ts";
import { useCalled } from "./called.ts";
import { useTimeline, type Tab } from "./state.ts";
import { toTalk } from "./talk/go.ts";
import "./tabs.css";

const TABS: readonly (readonly [Tab, Key, KitIconName])[] = [
  ["time", "time.tab.time", "chart-gantt"],
  ["flow", "time.tab.flow", "workflow"],
  ["changes", "time.tab.changes", "file-diff"],
  ["rules", "time.tab.rules", "shield-check"],
];

/** The percentage of the plan at the moment that is looked at. A project nobody called has none. */
function Percent() {
  useLanguage();
  const at = useTimeline((chosen) => chosen.at);
  const now = useScene("events", (scene) => scene?.percent?.value ?? null);
  const then = usePastScene(at, (scene) => scene?.percent?.value ?? null);
  const value = at === null ? now : then;
  if (value === null) return null;
  return <span className="tl-share">{formatNumber(value / 100, { style: "percent" })}</span>;
}

/**
 * In a narrow window the bar has the percentage of the plan where the tabs stood (SPEC.md chapter
 * 12). The day is about all projects and has none.
 */
export function Share() {
  const narrow = useNarrowWindow();
  const day = useTimeline((chosen) => chosen.page === "day");
  return narrow && !day ? <Percent /> : null;
}

export function Tabs({ below = false }: { below?: boolean }) {
  useLanguage();
  const tab = useTimeline((chosen) => chosen.tab);
  const isTalk = useTimeline((chosen) => below && chosen.page === "talk");
  // The day of all projects is no view of one of the tabs (SPEC.md 8.13), and neither is this one.
  const none = useTimeline((chosen) => chosen.page === "day") || isTalk;
  // An earlier moment has no conversation: its strip tells of that moment.
  const hasTalk = useTimeline((chosen) => below && chosen.at === null);
  // A project nobody called yet has no tabs.
  if (!useCalled()) return null;
  return (
    <nav className={below ? "tl-tabs-below" : "tl-tabs"} aria-label={t("time.tabs")}>
      {TABS.map(([id, text, icon]) => {
        const on = !none && tab === id;
        return (
          <button
            key={id}
            type="button"
            className={on ? "tl-tab tl-tab-on" : "tl-tab"}
            aria-current={on ? "page" : undefined}
            onClick={() => useTimeline.getState().set({ tab: id, page: null })}
          >
            {below && <KitIcon name={icon} size={18} />}
            {t(text)}
          </button>
        );
      })}
      {hasTalk && (
        <button
          type="button"
          className={isTalk ? "tl-tab tl-tab-on" : "tl-tab"}
          aria-current={isTalk ? "page" : undefined}
          onClick={() => toTalk(useTimeline.getState().call)}
        >
          <Drawn shape={BALLOON} size={18} weight={1.9} className="kit-ico" />
          {t("time.talk")}
        </button>
      )}
    </nav>
  );
}
