// The tab `Conversation` (docs/inside.md section 3): one conversation of the project with what was said
// in it, what became of work that was started in the app, and the field that answers. A narrow window
// has it as a view of its own.
import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import type { AppEvent, Call } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import { isEscape } from "../../base/index.ts";
import { Menu } from "../../base/Menu.tsx";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { AgentMark, agentName, KitIcon } from "../../kit/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { readBack, useRecorded, useRunsWith } from "../../pro/data/index.ts";
import { callsIn, isInWork, saidIn } from "../../pro/start/calc/work.ts";
import { momentText } from "../../pro/timeline/calc/index.ts";
import { AtLimit, Composer, Controls, standingOf } from "../../say/index.ts";
import { useHostReady } from "../../state/shell.ts";
import { endWith, isAway, usePlaces, Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { beganWith, chosenIn, goesOnIn, listed, partIn } from "./calc.ts";
import { useCaret } from "./go.ts";
import { Messages } from "./Messages.tsx";
import { Work } from "./Work.tsx";
import "./talk.css";

const NO_RUNS: readonly CodeRun[] = [];

const nameOf = ({ title, agent }: Call): string => title || agentName(agent, true);

/** How a conversation stands, in a word or two. Nothing here is yellow: its request has the colour. */
function standOf(call: Call, ready: boolean): string {
  const { ended, state, reach } = call;
  if (ended)
    return t("canvas.end.at", { time: momentText(ended.at, currentLanguage(), Date.now()) });
  if (!ready) return t("time.does.away");
  if (reach.hold !== null)
    return t(reach.hold === "pause" ? "start.work.paused" : "kit.state.stopped");
  if (state === "waiting") return t("kit.state.waiting");
  if (standingOf(call) === "limit") return t("kit.state.limit");
  return t(state === "working" ? "time.does.work" : "time.does.idle");
}

/** The conversation on screen. Where the project has several, the line is a menu of them. */
function Head({ call, all }: { call: Call; all: readonly Call[] }) {
  const isReady = useHostReady();
  const [place = null, ...places] = usePlaces([call.id, ...all.map(({ id }) => id)]);
  const isHere = call.origin === "called" && call.reach.by === "lemon";
  const isMenu = all.length > 1;
  const line = (
    <>
      <AgentMark agent={call.agent} size={15} />
      <b>
        <Cut>{nameOf(call)}</Cut>
      </b>
      {isMenu && <KitIcon name="chevron-down" size={14} />}
      <Where place={place} />
      <span>{standOf(call, isReady && !isAway(place))}</span>
      {isHere && <span className="tl-talk-here">{t("time.talk.lemon")}</span>}
    </>
  );
  return (
    <div className={names("tl-talk-head", isAway(place) && "where-off")}>
      {isMenu ? (
        <Menu
          label={t("time.talk.all")}
          rows={all.map((one, at) => ({
            id: one.id,
            text: nameOf(one),
            agent: one.agent,
            note: standOf(one, isReady && !isAway(places[at] ?? null)),
            chosen: one.id === call.id,
            end: endWith(
              places[at] ?? null,
              one.id === call.id ? <KitIcon name="check" size={14} /> : undefined,
            ),
            onChoose: () => useTimeline.getState().set({ call: one.id }),
          }))}
        >
          <button type="button" className="tl-talk-one">
            {line}
          </button>
        </Menu>
      ) : (
        <div className="tl-talk-one">{line}</div>
      )}
    </div>
  );
}

/** The events of the conversation, and of all of its Run: its messages are among them. */
function useOwn(calls: readonly Call[], call: Call): readonly AppEvent[] {
  // It can have begun before the day on screen.
  const since = Math.min(...callsIn(calls, call.id).map(({ called }) => called));
  useEffect(() => readBack(since), [since]);
  return useRecorded(
    useShallow(({ model }) =>
      model.events.filter(isInWork(beganWith(model.events, calls, call), call.id)),
    ),
  );
}

/** Whether every event since a moment is there, so that a conversation without a message has none. */
const useRead = ({ called, reading }: Call): boolean =>
  useRecorded(({ state, from }) => state === "ready" && (from === null || from <= called)) &&
  reading === null;

function Shown({
  call,
  calls,
  runs,
}: {
  call: Call;
  calls: readonly Call[];
  runs: readonly CodeRun[];
}) {
  const events = useOwn(calls, call);
  const said = useMemo(() => saidIn(events, call.id), [events, call.id]);
  const isRead = useRead(call);
  const run = runs.find(({ id }) => id === call.run) ?? null;
  return (
    <>
      {call.origin === "app" && <Work {...{ call, run, events }} {...partIn(calls, runs, call)} />}
      <Messages said={said} agent={call.agent} isRead={isRead} />
    </>
  );
}

const LIST = ".tl-talk-list";

export function Talk() {
  useLanguage();
  const calls = useRecorded(useShallow(({ model }) => model.calls));
  const chosen = useTimeline((now) => now.call);
  const wanted = chosenIn(calls, chosen);
  const runs = useRunsWith(wanted?.run ?? null) ?? NO_RUNS;
  const box = useRef<HTMLDivElement>(null);
  useCaret(box, LIST);
  if (wanted === null)
    return (
      <div className="tl-talk">
        <p className="tl-talk-none">{t("canvas.follow.none")}</p>
      </div>
    );
  // The agent of a copy can have gone on in a new conversation.
  const call = goesOnIn(calls, runs, wanted);
  return (
    <div ref={box} className="tl-talk">
      <Head call={call} all={listed(calls, runs)} />
      <Shown key={call.id} {...{ call, calls, runs }} />
      <AtLimit call={call} look="timeline" />
      {/* Escape leaves the field first, and then the view. */}
      <div
        className="tl-talk-say"
        onKeyDown={(event) => {
          if (isEscape(event)) box.current?.querySelector<HTMLElement>(LIST)?.focus();
        }}
      >
        <Composer
          key={call.id}
          call={call}
          look="timeline"
          end={<Controls key={call.id} call={call} look="timeline" small isBesideField />}
        />
      </div>
    </div>
  );
}

/** The tab in a narrow window, which has no right column. */
export function TalkPage() {
  useLanguage();
  return (
    <main className="tl-talk-page" data-region="" tabIndex={-1} aria-label={t("time.talk")}>
      <Talk />
    </main>
  );
}
