// The tab of the changes: the changes of the day by file and time, the code of one and what undoing it
// does (docs/canvas-timeline.md, SPEC.md 8.9). A narrow window has a list in place of the chart.
import { useCallback, useMemo, useState } from "react";
import { names } from "../../base/names.ts";
import { nameIn } from "../../canvas/two/say.ts";
import { KitButton } from "../../kit/KitButton.tsx";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { entriesOf, scopeOf } from "../../pro/changes/calc.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { Branches } from "./Branches.tsx";
import { awayOf, Bar, Chart, chartHeight, tagOf, type Named } from "./Chart.tsx";
import { Code } from "./Code.tsx";
import { useApplyWaits, useDay, useEvents } from "./data.ts";
import { useAt, useFolder } from "./folder.ts";
import { Git } from "./Git.tsx";
import { Rewound, rewoundWide } from "./Rewound.tsx";
import { useRoom, widthOf } from "./room.ts";
import { chosenOf, isOwn, nameOf, taskKeyOf, type DaySet } from "./sets.ts";
import { setName, useWordsThere, type Missing } from "./there.ts";
import { useToast, type Say } from "./Toast.tsx";
import { Undo } from "./Undo.tsx";
import "./changes.css";

/** From this width the code and what undoing does stand side by side. */
const WIDE = 1100;
const NO_SETS: readonly DaySet[] = [];

/** The code of a set, what undoing it does, its commit, and the branches that can come in. */
function Detail({
  named,
  since,
  until,
  own,
  say,
}: {
  named: Named;
  since: number;
  until: number | null;
  own: DaySet | null;
  say: Say;
}) {
  const { set, name } = named;
  const { task, run, far } = set;
  const isNow = useTimeline((chosen) => chosen.at === null);
  const scope = useMemo(() => scopeOf({ task, run }, { since, until }), [task, run, since, until]);
  const folder = useFolder(far);
  const { project } = folder;
  const { data, problem } = useAt(
    folder,
    "changes.list",
    project === null ? null : { workspace: project, scope },
  );
  const files = data?.files ?? null;
  const entries = useMemo(() => entriesOf(files ?? [], scope, null), [files, scope]);
  return (
    <>
      <Code set={set} name={name} entries={entries} problem={problem} />
      <div className="tl-detail-side">
        <Undo set={set} name={name} files={files} scope={scope} own={own} say={say} />
        {/* The commit of the folder the set is in, which can be that of a paired computer. */}
        {isNow && <Git named={named} {...(far && { folder: far.key })} />}
        {isNow && <Branches {...(far && { folder: far.key })} />}
      </div>
    </>
  );
}

/** The sets as a list, the newest first. */
const Sets = ({
  sets,
  chosen,
  choose,
}: {
  sets: readonly Named[];
  chosen: DaySet;
  choose: (set: DaySet) => void;
}) => (
  <div className="tl-sets">
    {sets.toReversed().map(({ set, name }) => (
      <button
        key={nameOf(set)}
        type="button"
        data-away={awayOf(set)}
        className={names("tl-set", set === chosen && "tl-set-on")}
        aria-pressed={set === chosen}
        onClick={() => choose(set)}
      >
        <span className={names("tl-set-bar", set.reverted && "tl-bar-undone")}>
          <Bar set={set} />
        </span>
        <span className="tl-set-name" data-tip-cut="">
          {name}
        </span>
        <Where place={set.far?.place ?? null} />
        <em>{[tagOf(set), clockTime(set.at)].filter((one) => one !== null).join(", ")}</em>
      </button>
    ))}
  </div>
);

/** The folders there whose sets are not among the others, each with the reason. */
const NotRead = ({ missing }: { missing: readonly Missing[] }) =>
  missing.map(({ folder: { key, place }, problem, again }) => (
    <div key={key} className="tl-nothing tl-far-missing" role="alert">
      <p>{t("farFiles.missing", { computer: nameIn(place), why: whyNot(problem) })}</p>
      <KitButton small onClick={again}>
        {t("parts.again")}
      </KitButton>
    </div>
  ));

export function Changes() {
  useEvents();
  const narrow = useNarrowWindow();
  const isThere = useHostReady();
  const at = useTimeline((chosen) => chosen.at);
  const task = useTimeline((chosen) => chosen.change);
  const applies = useApplyWaits() && at === null;
  const model = useRecorded((recorded) => recorded.model);
  const { told, problem, again, missing } = useDay();
  /** Which of two sets of one task is meant. */
  const [key, setKey] = useState<string | null>(null);
  const [toast, say] = useToast();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const room = useRoom(scroller);

  const day = told?.sets;
  const words = useWordsThere(day ?? NO_SETS);
  // The names are in the language of the window, so they are read again when it changes.
  const language = useLanguage();
  const sets = useMemo(
    () => (day ?? NO_SETS).map((set): Named => ({ set, name: setName(model, set, words) })),
    [day, model, words, language],
  );
  const chosen = day ? chosenOf(day, task, key) : null;
  const choose = useCallback((set: DaySet) => {
    setKey(nameOf(set));
    useTimeline.getState().set({ change: taskKeyOf(set) });
  }, []);

  const top =
    at !== null ? (
      <Rewound
        at={at}
        room={narrow && room ? room.width - 42 - widthOf(t("timeTabs.changes"), 24) : undefined}
      />
    ) : applies ? (
      <KitButton onClick={() => useTimeline.getState().set({ page: "apply" })}>
        {t("timeTabs.apply")}
      </KitButton>
    ) : null;
  const taken = at !== null ? rewoundWide(at) : applies ? widthOf(t("timeTabs.apply"), 15) + 32 : 0;
  const named = sets.find(({ set }) => set === chosen);
  const high = room && !narrow && sets.length > 0 ? chartHeight(sets) : 0;
  return (
    <section
      className={names("tl-view", !isThere && "tl-view-away")}
      data-region=""
      tabIndex={-1}
      aria-label={t("timeTabs.changes")}
    >
      <div ref={setScroller} className={names("tl-scroll", narrow && "tl-stack")}>
        {narrow ? (
          <div className="tl-stack-head">
            <h3>{t("timeTabs.changes")}</h3>
            {top}
          </div>
        ) : (
          top && <div className="tl-corner">{top}</div>
        )}
        {problem && !told && (
          <div className="tl-nothing" role="alert">
            <p>{whyNot(problem)}</p>
            <KitButton small onClick={again}>
              {t("parts.again")}
            </KitButton>
          </div>
        )}
        {told && sets.length === 0 && (
          <div className="tl-nothing">
            <p>{t(at === null ? "changes.none" : "changes.none.until")}</p>
            {at === null && <Git named={null} />}
            {at === null && <Branches />}
          </div>
        )}
        {told && <NotRead missing={missing} />}
        {told && chosen && named && room && (
          <>
            {narrow ? (
              <Sets sets={sets} chosen={chosen} choose={choose} />
            ) : (
              <Chart {...{ sets, chosen, taken, choose }} width={room.width} />
            )}
            <div
              className={names("tl-detail", (narrow || room.width < WIDE) && "tl-detail-one")}
              data-away={awayOf(chosen)}
              style={narrow ? undefined : { minHeight: Math.max(324, room.height - high - 68) }}
            >
              <Detail
                key={nameOf(chosen)}
                named={named}
                since={told.since}
                until={chosen.far ? chosen.far.until : told.until}
                own={
                  told.sets.findLast(
                    (set) => isOwn(set) && !set.reverted && set.far?.key === chosen.far?.key,
                  ) ?? null
                }
                say={say}
              />
            </div>
          </>
        )}
      </div>
      {toast}
    </section>
  );
}
