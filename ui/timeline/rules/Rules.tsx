// The tab of the saved answers (docs/canvas-timeline.md, SPEC.md 8.11): what passes without asking,
// what always asks and the decisions that hold, each with the times of the day it was used.
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Decision } from "../../../shared/journal.ts";
import type { ApprovalRule } from "../../../shared/session.ts";
import { useNow } from "../../base/now.ts";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { KitButton } from "../../kit/KitButton.tsx";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { Source } from "../../kit/Source.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { wordsIn } from "../../pro/decisions/ledger.ts";
import { dayStart } from "../../pro/timeline/calc/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { wordsOf } from "../../settings/rules/words.ts";
import { openRequests, useData } from "../../state/data.ts";
import { decide } from "../../state/decide.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { useTyped } from "../../state/view.ts";
import { useEvents } from "../changes/data.ts";
import { Rewound, rewoundWide } from "../changes/Rewound.tsx";
import { useRoom, widthOf } from "../changes/room.ts";
import { ToastButton, useToast } from "../changes/Toast.tsx";
import { scale, tick, type Scale } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { savedAgain, useAnswers, useSend, written, writtenAgain } from "./data.ts";
import {
  AFTER,
  appliesOf,
  dangersOf,
  isThere,
  keptOf,
  lasting,
  marksOf,
  passesOf,
  seenOf,
  type Wait,
} from "./rows.ts";
import "../changes/changes.css";
import "./rules.css";

const MINUTE = 60_000;
/** The line moves so often. */
const EACH_MS = 5000;

// ---- where everything stands -------------------------------------------------------------------

interface Places {
  narrow: boolean;
  width: number;
  /** The first group, the height of a row and what the head of a group takes above its rows. */
  top: number;
  row: number;
  head: number;
  /** The left edge of the rows and their distance to the right one. */
  left: number;
  edge: number;
  time: { x: number; width: number };
}

function placesOf(width: number, narrow: boolean): Places {
  if (narrow)
    return {
      ...{ narrow, width, top: 96, row: 62, head: 52, left: 16, edge: 16 },
      time: { x: 16, width: width - 32 },
    };
  const isWide = width >= 1180;
  const x = isWide ? 560 : 400;
  return {
    ...{ narrow, width, top: 84, row: 52, head: 0, left: 230, edge: 24 },
    time: { x, width: width - x - (isWide ? 180 : 150) },
  };
}

/** Between two groups. */
const GAP = 34;

// ---- a row -------------------------------------------------------------------------------------

interface Row {
  key: string;
  name: ReactNode;
  /** The whole name, for the pointer and for the button that takes the row away. */
  title: string;
  marks: ReactNode;
  end: ReactNode;
  /** Null for one that cannot be taken away, and at an earlier moment. */
  remove: (() => void) | null;
  /** It never can. */
  locked?: boolean;
}

interface Group {
  id: string;
  title: string;
  about: string;
  rows: Row[];
}

function Line({ row, top, places, off }: { row: Row; top: number; places: Places; off: boolean }) {
  const { name, title, marks, end, remove, locked = false } = row;
  return (
    <li className="tl-rule" style={{ top, left: places.left, right: places.edge }}>
      <span
        className="tl-rule-name"
        style={{ width: places.narrow ? places.width - 140 : places.time.x - 250 }}
        {...tip(title)}
      >
        {name}
      </span>
      <span className="tl-rule-marks" aria-hidden="true" style={{ left: -places.left }}>
        {marks}
      </span>
      <span className="tl-rule-end">
        {end}
        {locked && (
          <i className="tl-rule-lock" role="img" aria-label={t("timeTabs.rules.locked")}>
            <KitIcon name="lock" size={14} />
          </i>
        )}
        {remove && (
          <button
            type="button"
            aria-label={t("timeTabs.rules.remove", { rule: title })}
            {...tip(t("timeTabs.rules.removeIt"))}
            disabled={off}
            onClick={remove}
          >
            <KitIcon name="x" size={15} />
          </button>
        )}
      </span>
    </li>
  );
}

const Count = ({ count }: { count: number }) => (
  <b>{count > 0 ? t("timeTabs.rules.times", { count }) : t("timeTabs.rules.none")}</b>
);

const Passes = ({ times, on }: { times: readonly number[]; on: Scale }) =>
  times.map((at, i) => (
    <i key={i} className="tl-pass" style={{ left: on.at(at) }} {...tip(clockTime(at))} />
  ));

const Dots = ({ times, on }: { times: readonly number[]; on: Scale }) =>
  times.map((at) => (
    <i key={at} className="tl-kept" style={{ left: on.at(at) - 6 }} {...tip(clockTime(at))} />
  ));

const Waits = ({ waits, on, now }: { waits: readonly Wait[]; on: Scale; now: number }) =>
  waits.map(({ from, to }) => (
    <i
      key={from}
      className={names("tl-asked", to !== null && "tl-asked-over")}
      style={{ left: on.at(from), width: Math.max(4, on.at(to ?? now) - on.at(from)) }}
      {...tip(t(to === null ? "timeTabs.rules.waits" : "timeTabs.rules.waited"))}
    />
  ));

/** Where a decision comes from: the person wrote it, or confirmed what an agent assumed. */
const From = ({ isOwn }: { isOwn: boolean }) =>
  isOwn ? (
    <em className="tl-rule-own">{t("decisions.from.person")}</em>
  ) : (
    <Source kind="confirmed" />
  );

// ---- a decision by hand ------------------------------------------------------------------------

const FIELD = "tl.decision";

function Add({ off, save }: { off: boolean; save: (text: string) => Promise<boolean> }) {
  const [isOpen, setOpen] = useState(false);
  const [typed, type] = useTyped(FIELD);
  const button = useRef<HTMLButtonElement>(null);
  const text = typed.trim();
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const submit = async () => {
    if (off || text === "" || !(await save(text))) return;
    type("");
    close();
  };
  return (
    <div className="tl-add">
      {isOpen && (
        <form
          className="tl-add-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.stopPropagation();
            close();
          }}
        >
          <input
            className="tl-field"
            aria-label={t("timeTabs.rules.field")}
            placeholder={t("timeTabs.rules.field")}
            value={typed}
            // The person pressed the button for it.
            autoFocus
            onChange={(event) => type(event.target.value)}
          />
          <KitButton kind="dark" off={off || text === ""} onClick={() => void submit()}>
            {t("timeTabs.rules.save")}
          </KitButton>
        </form>
      )}
      <KitButton
        ref={button}
        off={off}
        aria-expanded={isOpen}
        onClick={() => (isOpen ? close() : setOpen(true))}
      >
        {t("timeTabs.rules.add")}
      </KitButton>
    </div>
  );
}

// ---- the tab -----------------------------------------------------------------------------------

export function Rules() {
  useLanguage();
  useEvents();
  const narrow = useNarrowWindow();
  const ready = useHostReady();
  const at = useTimeline((chosen) => chosen.at);
  const clock = useNow(() => Math.floor(currentMoment() / EACH_MS) * EACH_MS);
  const now = at ?? clock;
  const project = useRecorded((recorded) => recorded.project);
  const events = useRecorded((recorded) => recorded.model.events);
  const requests = useData((data) => openRequests(data));
  const { rules, approvals, decisions } = useAnswers();
  const [toast, say] = useToast();
  const send = useSend(say);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const room = useRoom(scroller);

  const seen = useMemo(() => seenOf(events, dayStart(now), now), [events, now]);
  const places = room && placesOf(room.width, narrow);

  const dropRule = async (rule: ApprovalRule) => {
    const about = `rule:${rule.id}`;
    if (!(await send(about, (key) => decide(key, "approval.removeRule", { rule: rule.id }))))
      return;
    rules.again();
    const back = async () => {
      if (!(await send(about, (key) => decide(key, "approval.saveRule", savedAgain(rule))))) return;
      rules.again();
      say(t("timeTabs.rules.added"));
    };
    say(
      t("timeTabs.rules.removed.asks"),
      <ToastButton onClick={() => void back()}>{t("timeTabs.rules.restore")}</ToastButton>,
    );
  };
  const retire = async (decision: Decision) => {
    if (project === null) return;
    const { id } = decision;
    const about = `decision:${id}`;
    if (
      !(await send(about, (key) =>
        decide(key, "journal.decide", { workspace: project, action: "retire", id }),
      ))
    )
      return;
    decisions.again();
    const back = async () => {
      if (
        !(await send(about, (key) =>
          decide(key, "journal.decide", writtenAgain(project, decision)),
        ))
      )
        return;
      decisions.again();
      say(t("timeTabs.rules.added"));
    };
    say(
      t("timeTabs.rules.removed"),
      <ToastButton onClick={() => void back()}>{t("timeTabs.rules.restore")}</ToastButton>,
    );
  };
  const kept = useMemo(
    () => (decisions.data ? keptOf(decisions.data.decisions, at) : null),
    [decisions.data, at],
  );
  const save = async (text: string): Promise<boolean> => {
    if (project === null || kept === null) return false;
    if (isThere(kept, text)) {
      say(t("timeTabs.rules.known"));
      return true;
    }
    if (
      !(await send("decision:new", (key) => decide(key, "journal.decide", written(project, text))))
    )
      return false;
    decisions.again();
    say(t("timeTabs.rules.added"));
    return true;
  };

  const told = rules.data && approvals.data && kept;
  const groupsOf = (on: Scale): Group[] => {
    if (!told) return [];
    const passes = passesOf(approvals.data!.approvals, seen);
    const asked = (key: string, title: string, waits: Wait[]): Row => ({
      ...{ key, title, name: title, remove: null, locked: true },
      marks: <Waits waits={waits} on={on} now={now} />,
      end: <Count count={waits.length} />,
    });
    return [
      {
        id: "allowed",
        title: t("timeTabs.rules.allowed"),
        about: t("timeTabs.rules.allowed.about"),
        rows: lasting(rules.data!.rules, now).map((rule): Row => {
          const { what, about: covers } = wordsOf(rule);
          // The settings have a group for these; here they stand among those of the project.
          const about =
            rule.workspace === "*" ? t("timeTabs.rules.everywhere", { what: covers }) : covers;
          const times = passes.get(rule.id) ?? [];
          return {
            key: rule.id,
            title: `${what}, ${about}`,
            name: (
              <>
                {what} <em>{about}</em>
              </>
            ),
            marks: <Passes times={times} on={on} />,
            end: <Count count={times.length} />,
            remove: at === null ? () => void dropRule(rule) : null,
          };
        }),
      },
      {
        id: "asks",
        title: t("timeTabs.rules.asks"),
        about: t("timeTabs.rules.asks.about"),
        rows: [
          asked("danger", t("timeTabs.rules.danger"), dangersOf(approvals.data!.approvals, seen)),
          asked(
            "apply",
            t("timeTabs.apply"),
            appliesOf(
              events,
              requests.filter((one) => one.project === project),
              seen,
            ),
          ),
        ],
      },
      {
        id: "kept",
        title: t("timeTabs.rules.kept"),
        about: t("timeTabs.rules.kept.about"),
        rows: kept!.map(({ decision, from }): Row => {
          const words = wordsIn(decision.value)
            .map(({ text }) => text)
            .join("");
          return {
            ...{ key: String(decision.id), title: words, name: words },
            marks: <Dots times={marksOf(decision, seen)} on={on} />,
            end: <From isOwn={from === "person"} />,
            remove: at === null ? () => void retire(decision) : null,
          };
        }),
      },
    ];
  };

  const failed = [rules, approvals, decisions].find(
    ({ data, problem }) => data === null && problem !== null,
  );
  const wide = widthOf(t("timeTabs.rules"), narrow ? 24 : 28);
  return (
    <section
      className={names("tl-view", !ready && "tl-view-away")}
      data-region=""
      tabIndex={-1}
      aria-label={t("timeTabs.rules")}
    >
      <div ref={setScroller} className={names("tl-scroll", narrow && "tl-rules-narrow")}>
        <div className="tl-rules-head">
          <h3>{t("timeTabs.rules")}</h3>
          {at !== null && (
            <Rewound at={at} room={narrow && room ? room.width - 50 - wide : undefined} />
          )}
        </div>
        {at === null && <Add off={!ready || kept === null} save={save} />}
        {failed?.problem && (
          <div className="tl-nothing tl-rules-nothing" role="alert">
            <p>{whyNot(failed.problem)}</p>
            <KitButton small onClick={failed.again}>
              {t("parts.again")}
            </KitButton>
          </div>
        )}
        {told && places && (
          <Table
            places={places}
            seen={seen}
            height={room!.height}
            free={at === null ? 0 : 24 + wide + 18 + rewoundWide(at)}
            groupsOf={groupsOf}
            off={!ready}
          />
        )}
      </div>
      {toast}
    </section>
  );
}

function Table({
  places,
  seen: { from, now },
  height,
  free,
  groupsOf,
  off,
}: {
  places: Places;
  seen: { from: number; now: number };
  height: number;
  /** The left end of the ruler that is taken by what stands beside the title. */
  free: number;
  groupsOf: (on: Scale) => Group[];
  off: boolean;
}) {
  const { narrow, time, top, row, head, left, edge } = places;
  const on = scale(time.x, time.width, from, now + AFTER);
  const step = tick(on.perMinute) * MINUTE;
  const day = dayStart(from);
  const ticks: number[] = [];
  for (let at = day + Math.ceil((from - day) / step) * step; at <= on.to; at += step)
    ticks.push(at);

  let y = top;
  const groups = groupsOf(on).map((group) => {
    const start = y;
    // The words of a group need the height of a row when it has none.
    y += head + Math.max(1, group.rows.length) * row + GAP;
    return { ...group, start };
  });
  const lines = { top: 60, height: y - 96 };
  return (
    <div className="tl-rules" style={{ height: Math.max(y + 66, height) }}>
      {!narrow && (
        <>
          <div className="tl-ruler" style={{ top: 34 }} aria-hidden="true">
            {ticks.map(
              (at) =>
                on.at(at) - 26 > free && (
                  <span key={at} style={{ left: on.at(at) }}>
                    {clockTime(at)}
                  </span>
                ),
            )}
          </div>
          {ticks.map((at) => (
            <i key={at} className="tl-rules-tick" style={{ left: on.at(at), ...lines }} />
          ))}
          <i className="tl-rules-now" style={{ left: on.at(now), ...lines }} />
        </>
      )}
      {groups.map(({ id, title, about, rows, start }) => (
        <section key={id} aria-labelledby={`tl-rules-${id}`}>
          <div className="tl-rules-group" style={{ top: narrow ? start - 6 : start }}>
            <h4 id={`tl-rules-${id}`}>{title}</h4>
            <p>{about}</p>
          </div>
          <ul>
            {rows.map((one, i) => (
              <Line
                key={one.key}
                row={one}
                top={start + head + i * row - 14}
                places={places}
                off={off}
              />
            ))}
            {rows.length === 0 && (
              <li className="tl-rule" style={{ top: start + head - 14, left, right: edge }}>
                <span className="tl-rule-name tl-rule-empty">{t("timeTabs.rules.none")}</span>
              </li>
            )}
          </ul>
        </section>
      ))}
      <p className="tl-rules-note" style={{ top: y + 4, left, right: edge }}>
        {t("timeTabs.rules.note")}
      </p>
    </div>
  );
}
