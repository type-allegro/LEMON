// The column at the right (SPEC.md 8.1): my turn, the plan, the chosen step and a conversation
// (docs/inside.md section 3). At an earlier moment it tells of that moment instead, and nothing can be
// answered in it.
import { names } from "../../base/names.ts";
import { t } from "../../l10n/index.ts";
import { useTimeline, type RightTab } from "../state.ts";
import { useConnected } from "../../where/index.ts";
import { Talk } from "../talk/Talk.tsx";
import { useMoment } from "./data.ts";
import { lowOf } from "./layout.ts";
import { panelOf, PanelTabs } from "./parts.tsx";
import { PlanList } from "./PlanList.tsx";
import { Rewound } from "./Rewound.tsx";
import { StepInfo } from "./StepInfo.tsx";
import { Turn, useRequests } from "./Turn.tsx";

export function Right({ width, height }: { width: number; height: number }) {
  const at = useMoment();
  const tab = useTimeline((chosen) => chosen.right);
  const { mine } = useRequests();
  const count = useConnected(mine).filter(({ state }) => state === "open").length;
  return (
    <aside
      className={names("tl-right")}
      style={{ width }}
      aria-label={t(at === null ? "time.turn" : "time.past.name")}
      data-region=""
      tabIndex={-1}
    >
      {at !== null ? (
        <Rewound at={at} height={height} />
      ) : (
        <>
          <PanelTabs<RightTab>
            name="tl-right"
            label={t("time.turn")}
            value={tab}
            tabs={[
              {
                id: "turn",
                text: count > 0 ? t("time.turn.count", { count }) : t("time.turn"),
                dot: count > 0 && tab !== "turn",
              },
              { id: "plan", text: t("time.plan") },
              { id: "step", text: t("time.step") },
              { id: "talk", text: t("time.talk") },
            ]}
            onChoose={(right) => useTimeline.getState().set({ right })}
          />
          <div
            className={names("tl-rbody", tab === "talk" && "tl-rbody-talk")}
            {...panelOf("tl-right", tab)}
          >
            {/* In a low window the cards of the requests are drawn lower (SPEC.md chapter 12). */}
            {tab === "turn" && <Turn tight={lowOf(height)} />}
            {tab === "plan" && <PlanList />}
            {tab === "step" && <StepInfo />}
            {tab === "talk" && <Talk />}
          </div>
        </>
      )}
    </aside>
  );
}
