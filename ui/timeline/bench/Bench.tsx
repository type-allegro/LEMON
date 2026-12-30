// The workbench round the time board (SPEC.md 8.1): the tree, the code and the right column above, the
// bar with the buttons between, and the board with its rows in the place below. The status row stands
// under every tab and is a part of its own (Status.tsx).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { names } from "../../base/names.ts";
import { t } from "../../l10n/index.ts";
import { startCode, useRecorded } from "../../pro/data/index.ts";
import { rowsByAgent, rowsByFeature } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import { useClips, useScene } from "../../scene/use.ts";
import { usePlan } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useTimeline } from "../state.ts";
import { Bar } from "./Bar.tsx";
import { useMoment, useWhole, WorkProvider } from "./data.ts";
import { BAR, columnsOf, fileLanesIn, ghostLanes, lanesIn, sharesOf, type Rows } from "./layout.ts";
import { useLocal } from "./local.ts";
import { followed } from "./moves.ts";
import { Right } from "./Right.tsx";
import { Tree } from "./Tree.tsx";
import { useRequests } from "./Turn.tsx";
import { Viewer } from "./Viewer.tsx";
import "./Bench.css";

const MINUTE = 60_000;

/**
 * The lanes of the board in what is seen of the time: they say how much height it needs. They are
 * those of now at an earlier moment too, for the board has what came later there as well, only pale:
 * the bar stands still while the line moves.
 */
function useLanes(): Pick<Rows, "lanes" | "more"> {
  const group = useTimeline((chosen) => chosen.group);
  const span = useTimeline((chosen) => chosen.span);
  const chosen = useTimeline((now) => now.from);
  // To the minute: nobody sees the board move by a second.
  const now = useScene("events", (scene) =>
    scene === null ? null : Math.floor(scene.at / MINUTE) * MINUTE,
  );
  const end = useScene("events", (scene) => scene?.end?.at ?? null);
  const start = usePlan((plan) => plan?.created ?? 0);
  useEffect(() => useLocal.setState({ end }), [end]);
  const features = useScene("events", (scene) => scene?.features.map(({ id }) => ({ id })) ?? []);
  // What was dropped from the plan, in the time it would have taken.
  const dropped = useScene("events", (scene) =>
    (scene?.changed?.dropped ?? []).flatMap(({ id, was }) =>
      was?.begin != null && was.end !== null
        ? [
            {
              feature: scene!.steps.find((step) => step.id === id)?.feature ?? "",
              agent: scene!.calls.find((call) => call.id === was.call)?.agent ?? "",
              ...{ from: was.begin, to: was.end },
            },
          ]
        : [],
    ),
  );
  const clips = useClips();
  const events = useRecorded((recorded) => recorded.model.events);
  const from = chosen ?? (now === null ? 0 : followed(now, span, end, start));
  return useMemo(() => {
    const to = from + span * MINUTE;
    if (group === "file") return { lanes: fileLanesIn(events, from, to) };
    if (!clips) return { lanes: [] };
    const rows =
      group === "agent"
        ? rowsByAgent(clips)
        : rowsByFeature(clips, { features } as unknown as Scene);
    const ghosts = dropped.map((one) => ({ group: one[group], from: one.from, to: one.to }));
    const more = ghostLanes(rows, ghosts, { from, to, now: now ?? 0 });
    return { lanes: lanesIn(rows, group, from, to), more };
  }, [clips, dropped, events, features, group, from, now, span]);
}

/** The size the frame gives the workbench. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const { current } = ref;
    if (!current) return;
    const look = () => setSize({ width: current.clientWidth, height: current.clientHeight });
    look();
    const watched = new ResizeObserver(look);
    watched.observe(current);
    return () => watched.disconnect();
  }, []);
  return { ref, size };
}

/** The tree over the code, until something else is pressed. */
function Drawer() {
  const close = () => useLocal.setState({ drawer: false });
  useCommand("bench-files", { keys: "Escape", run: close });
  return (
    <>
      <div className="tl-scrim" onPointerDown={close} />
      <Tree over />
    </>
  );
}

/**
 * `children` is the time board with its rows below, in the place the bar was dragged to. `zoom` is
 * the board's control of the span, which stands in the bar with the buttons.
 */
export function Bench({ zoom, children }: { zoom: ReactNode; children: ReactNode }) {
  useEffect(() => startCode(), []);
  const { ref, size } = useSize();
  const at = useMoment();
  const work = useWhole();
  const lanes = useLanes();
  const group = useTimeline((chosen) => chosen.group);
  const split = useTimeline((chosen) => chosen.split);
  const drawer = useLocal((local) => local.drawer);
  const { mine } = useRequests();
  const waiting = at === null && mine.some(({ state }) => state === "open");

  const { width, height } = size ?? { width: 0, height: 0 };
  const { top, folded, least, most } = sharesOf(height, { ...lanes, group }, { split, waiting });
  const { tree, code, right } = columnsOf(width);
  return (
    <WorkProvider value={work}>
      <div
        ref={ref}
        className={names("tl-bench", folded && "tl-bench-low")}
        role="group"
        aria-label={t("time.bench")}
      >
        {size && (
          <>
            <div className="tl-top" style={{ height: top }}>
              {tree > 0 && <Tree />}
              <Viewer width={code} drawer={tree === 0} />
              <Right width={right} height={top} />
              {tree === 0 && drawer && <Drawer />}
            </div>
            <Bar {...{ top, height, least, most, zoom }} />
          </>
        )}
        <div className="tl-low" style={{ top: top + BAR }}>
          {children}
        </div>
      </div>
    </WorkProvider>
  );
}
