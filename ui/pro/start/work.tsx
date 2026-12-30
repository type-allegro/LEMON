// Work that was started in the app (docs/desktop.md sections 12.10 and 14.7): how it stands, what was
// said and the field for the next message. One agent of a Run is chosen: the copy, the messages and
// the field are his.
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import type { AppEvent, Call, CallId } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AgentMark,
  AGENTS,
  Button,
  Cut,
  Dialog,
  GrowField,
  Segmented,
  Subject,
  type IconName,
} from "../../base/index.ts";
import { Told } from "../../common/asks/words.tsx";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useDecision } from "../../state/decide.ts";
import { useHostReady } from "../../state/shell.ts";
import { useTyped } from "../../state/view.ts";
import { useWords } from "../../state/words.ts";
import { openCopy } from "../copy.ts";
import { readBack, useRecorded, useRunsWith, useTaskName } from "../data/index.ts";
import { openChanges, openDialog, showRequest, usePro } from "../state.ts";
import { momentText, trackOf, type Track } from "../timeline/calc/index.ts";
import {
  callsIn,
  changesAt,
  failureOf,
  firstOf,
  isInWork,
  lastOf,
  partFor,
  partsOf,
  recordedAs,
  runOf,
  saidIn,
  stateOf,
  waitsFor,
  WHOLE,
  type Part,
  type Said,
  type WorkState,
} from "./calc/work.ts";
import { SPOT } from "./commands.ts";
import { Standing } from "./standing.tsx";
import { fieldOf, settle, tell, useSending, useTellKey } from "./tell.ts";
import "./work.css";

const MOST = 20_000;

/** The copies are there no more, or go in this moment. */
const GONE: ReadonlySet<WorkState> = new Set([
  "applying",
  "applied",
  "stopping",
  "stopped",
  "discarded",
]);

// ---- decisions -------------------------------------------------------------------------------

/** How each piece of work stood last, and how often that changed. */
const turns = new Map<string, { state: string; turn: number }>();

/**
 * The key of what can be decided about the work while it stands like this. When it stands another way
 * the same button is another decision: work that went on can be stopped again.
 */
function keyOf(work: string, state: WorkState): string {
  const last = turns.get(work);
  if (last?.state !== state) turns.set(work, { state, turn: (last?.turn ?? 0) + 1 });
  return `start.work:${work}:${turns.get(work)!.turn}`;
}

/** Asks before something is lost. The focus is on the button that changes nothing. */
function Ask({
  title,
  button,
  copies,
  busy,
  off,
  refused,
  onYes,
  onClose,
}: {
  title: string;
  button: string;
  copies: readonly string[];
  busy: boolean;
  off: boolean;
  refused: string | null;
  onYes: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      question
      onClose={onClose}
      title={title}
      start="footer button"
      footer={
        <>
          <Button onClick={onClose}>{t("start.task.cancel")}</Button>
          <Button kind="danger" busy={busy} off={off} onClick={onYes}>
            {button}
          </Button>
        </>
      }
    >
      {copies.length === 1
        ? t("start.lost.one", { copy: copies[0]! })
        : t("start.lost.more", { copies: copies.join(", ") })}
      {refused !== null && (
        <p role="alert" className="start-work-refused">
          {refused}
        </p>
      )}
    </Dialog>
  );
}

// ---- the messages ----------------------------------------------------------------------------

/** Every line as it was written: the marks inside a line are drawn, and those of lines stay letters. */
const Text = ({ text }: { text: string }) => (
  <p>
    {text
      .trimEnd()
      .split(/\r?\n/)
      .map((line, at) => (
        <Fragment key={at}>
          {at > 0 && "\n"}
          <Told>{line}</Told>
        </Fragment>
      ))}
  </p>
);

const Message = memo(function Message({
  who,
  at,
  text,
  missed = null,
  isUnsure = false,
}: {
  who: Tool | null;
  /** Null while it is on its way. */
  at: number | null;
  text: string;
  /** The agent that never got it, or that has not confirmed it. */
  missed?: string | null;
  isUnsure?: boolean;
}) {
  useLanguage();
  return (
    <li data-sending={at === null || undefined}>
      <header>
        {who && <AgentMark agent={who} named />}
        {who ? AGENTS[who].name : t("start.work.you")}
        {at === null ? (
          <span role="status">
            <i className="ui-turning" />
            {t("start.work.sending")}
          </span>
        ) : (
          <time dateTime={new Date(at).toISOString()}>
            {momentText(at, currentLanguage(), Date.now())}
          </time>
        )}
      </header>
      <Text text={text} />
      {missed !== null && (
        <p role="status" className="start-missed">
          {t(isUnsure ? "start.work.unsure" : "start.work.missed", { agent: missed })}
        </p>
      )}
    </li>
  );
});

/** Closer to the end than this, the list follows what comes. */
const NEAR = 40;

const Talk = memo(function Talk({
  said,
  session,
  agent,
}: {
  said: readonly Said[];
  session: number | null;
  agent: string;
}) {
  useLanguage();
  const all = useSending((sending) => sending.all);
  const left = useMemo(() => {
    const own = all.filter((one) => one.session === session);
    const recorded = recordedAs(own, said);
    return own.filter((one) => one.event === null && !recorded.has(one));
  }, [all, session, said]);

  const project = useRecorded((recorded) => recorded.project);
  const texts = useWords(
    project,
    useMemo(() => said.map(({ id }) => id), [said]),
  );
  const list = useRef<HTMLUListElement>(null);
  const isAtEnd = useRef(true);
  useLayoutEffect(() => {
    const box = list.current;
    // The person's own message is what they look for, wherever they had scrolled to.
    if (box && (isAtEnd.current || left.length > 0)) box.scrollTop = box.scrollHeight;
    // Who reads further up stays at what they read: the browser holds it while text above it grows.
  }, [said, left.length, texts]);
  // What stands above it can take a line more.
  useEffect(() => {
    const box = list.current!;
    const watch = new ResizeObserver(() => {
      if (isAtEnd.current) box.scrollTop = box.scrollHeight;
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <ul
      ref={list}
      className="start-talk"
      aria-label={t("start.work.messages")}
      tabIndex={0}
      onScroll={({ currentTarget: box }) => {
        isAtEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
      }}
    >
      {said.map(({ id, who, at, text, lost, unsure }) => (
        <Message
          key={id}
          who={who}
          at={at}
          text={texts.get(id) ?? tc(text)}
          missed={lost || unsure ? agent : null}
          isUnsure={unsure}
        />
      ))}
      {left.map(({ id, text }) => (
        <Message key={id} who={null} at={null} text={text} />
      ))}
    </ul>
  );
});

function Tell({
  field,
  part,
  session,
  after,
}: {
  field: string;
  part: Part;
  session: number | null;
  /** The last event of the conversation that is known. */
  after: number;
}) {
  const { tool } = part;
  const [text, type] = useTyped(field);
  const { busy, refused } = useDecision(useTellKey(session));
  const ready = useHostReady();
  return (
    <div className="start-tell">
      {refused !== null && (
        <p role="alert" className="start-work-refused">
          {refused}
        </p>
      )}
      <GrowField
        label={t("start.work.tell", { agent: AGENTS[tool].name })}
        value={text}
        onType={type}
        maxLength={MOST}
        busy={busy}
        disabled={!ready || session === null}
        onSend={() => {
          if (session !== null) void tell(field, session, after);
        }}
      />
    </div>
  );
}

// ---- how it stands ---------------------------------------------------------------------------

// ---- the panel -------------------------------------------------------------------------------

/** The conversations of the work that were started here. They change only when one of these does. */
function useCalls(): readonly Call[] {
  const known = useRecorded(({ model }) =>
    JSON.stringify(model.calls.filter(({ origin }) => origin === "app")),
  );
  return useMemo(() => JSON.parse(known) as Call[], [known]);
}

/** The events of the work, at whatever step of the plan: its messages are among them. */
function useEvents(
  first: number | null,
  calls: readonly Call[],
  call: CallId,
): readonly AppEvent[] {
  // It can have begun before the day on screen.
  const since = Math.min(...callsIn(calls, call).map(({ called }) => called));
  useEffect(() => readBack(since), [since]);
  const isIn = useMemo(() => isInWork(first, call), [first, call]);
  return useRecorded(useShallow(({ model }) => model.events.filter(isIn)));
}

/** The request the work waits for. */
const useAsked = (call: string | null, run: string | null) =>
  useData((data) => waitsFor(openRequests(data), call, run)?.id ?? null);

/**
 * At the right: work that was started in the app, with its messages. Of more than one piece of work at
 * a step that of the `meant` conversation is shown. What is shown stays until something is selected
 * again: other work can begin at the step, and a new conversation can go on for an agent.
 */
export function WorkProperties({ task, meant }: { task: string; meant: CallId | null }) {
  const selected = usePro((pro) => pro.selected);
  const [shown, show] = useState<(Pick<Part, "call" | "letter"> & { selected: unknown }) | null>(
    null,
  );
  const kept = shown?.selected === selected ? shown : null;
  const whose = kept?.call ?? meant;
  const track = useRecorded(({ model }) => trackOf(model, task));
  const calls = useCalls();
  const run = track ? runOf(track, calls, whose) : null;
  const runs = useRunsWith(run);
  const parts = useMemo(
    () => (track ? partsOf(track, calls, runs ?? [], whose) : []),
    [track, calls, runs, whose],
  );
  // Coming from a copy, the agent of that copy is the one that is meant.
  const letter = selected?.kind === "task" ? selected.letter : undefined;
  const part =
    parts.find(({ call }) => call === kept?.call) ??
    parts.find((one) => one.letter !== null && one.letter === (kept?.letter ?? letter)) ??
    partFor(parts, meant) ??
    parts[0];
  if (!track || !part) return null;
  const { call, letter: own } = part;
  // Before its Run is known an agent has no letter, and nobody knows which one is the first.
  const isKnown = run === null || own !== null;
  if (isKnown && (kept?.call !== call || kept.letter !== own))
    show({ selected, call, letter: own });
  return (
    <Work
      key={task}
      task={task}
      track={track}
      parts={parts}
      part={part}
      calls={calls}
      runs={runs ?? []}
      onChoose={(call) => show({ selected, call, letter: null })}
    />
  );
}

function Work({
  task,
  track,
  parts,
  part,
  calls,
  runs,
  onChoose,
}: {
  task: string;
  track: Track;
  parts: readonly Part[];
  part: Part;
  calls: readonly Call[];
  runs: readonly CodeRun[];
  onChoose: (call: string) => void;
}) {
  const call = calls.find(({ id }) => id === part.call) ?? null;
  const title = useTaskName(task);
  const run = runs.find(({ id }) => id === call?.run) ?? null;
  const request = useAsked(part.call, run?.id ?? null);
  const isInFolder = call !== null && call.run === null;
  const first = useMemo(() => firstOf(track, calls, part.call), [track, calls, part.call]);
  const events = useEvents(first, calls, part.call);
  const last = useMemo(
    () => (isInFolder ? lastOf(events, part.call) : WHOLE),
    [isInFolder, events, part.call],
  );
  // Work in a copy stands as its Run does, and is stopped by it. Until that is known, nothing about it
  // can be said or decided, and nothing be typed: the field belongs to the agent by its letter there.
  const isUnknown = call !== null && call.run !== null && run === null;
  const { letter, isPast } = part;
  const state = isUnknown
    ? "running"
    : stateOf({ run, letter, call, asked: request !== null, isPast, last });
  const { send, off: isOff, busy, refused } = useDecision(keyOf(part.call, state));
  const off = isOff || isUnknown;
  const [asking, ask] = useState<"stop" | "discard" | null>(null);
  const session = call?.session ?? null;
  // The same at every step of the plan that the work was at.
  const field = fieldOf(first === null ? task : `prompt:${first}`, part, session);
  useEffect(() => settle(events, calls), [events, calls]);
  const said = useMemo(() => saidIn(events, part.call), [events, part.call]);
  const copies = parts.flatMap(({ copy }) => (copy === null ? [] : [copy]));

  const stop = () =>
    run
      ? send("coderun.cancel", { run: run.id })
      : session !== null && send("session.stop", { session });
  const discard = () => run && send("coderun.reject", { run: run.id });
  const goOn = () =>
    run
      ? send("coderun.resume", { run: run.id })
      : session !== null && send("session.resume", { session });
  const again = () =>
    run && send("coderun.retry", { run: run.id, agent: failureOf(run, part.letter).again });
  // What an agent changed in the folder stays there, and a copy goes with its work. Nobody can say that
  // nothing is in it: what a command writes is known only after its end.
  const pressStop = () => (run ? ask("stop") : void stop());

  const showChanges = () => {
    if (run && part.letter !== null && !GONE.has(state))
      openCopy({ run: run.id, letter: part.letter });
    else if (run) openChanges(task, undefined, { run: run.id });
    else {
      const { plan } = useRecorded.getState().model;
      openChanges(changesAt(task, events, new Set(plan?.steps.map(({ id }) => id))));
    }
  };
  const isGone = state === "stopped" || state === "discarded" || state === "stopping";
  const canStop = ["running", "checking", "waiting", "paused"].includes(state);
  const button = (text: string, onClick: () => unknown, icon?: IconName) => (
    <Button icon={icon} off={off} busy={busy} onClick={() => void onClick()}>
      {text}
    </Button>
  );
  const goOnButton = button(t("start.work.goOn"), goOn, "play");
  const discardButton = run && (
    <Button off={off} onClick={() => ask("discard")}>
      {t("start.work.discard")}
    </Button>
  );
  const buttons: Partial<Record<WorkState, ReactNode>> = {
    waiting: request !== null && (
      <Button onClick={() => showRequest(request)}>{t("start.work.request")}</Button>
    ),
    ready: run && (
      <Button off={off} onClick={() => openDialog({ kind: "apply", run: run.id })}>
        {t("ask.apply.look")}
      </Button>
    ),
    paused: goOnButton,
    interrupted: (
      <>
        {goOnButton}
        {discardButton}
      </>
    ),
    failed: (
      <>
        {button(t("parts.again"), again, "refresh")}
        {discardButton}
      </>
    ),
  };
  const agent = AGENTS[part.tool].name;
  const inCopy = part.copy === null ? agent : t("start.work.copy", { agent, copy: SPOT });
  const [before, after] = isInFolder ? [t("start.work.folder", { agent }), ""] : inCopy.split(SPOT);
  /** The branch its copies began at, in the place of the folder (docs/inside.md section 8). */
  const from = run?.base.from;
  const [ahead, behind] = t("start.work.base", { branch: SPOT }).split(SPOT);
  return (
    <div className="start-work">
      <Subject
        title={title}
        // What the person wrote is the first message below.
        brief
        note={
          <>
            <span className="start-work-where">
              <AgentMark agent={part.tool} named />
              {before?.trim()}
              {part.copy !== null && <code>{part.copy}</code>}
              {after}
            </span>
            {from !== undefined && (
              <span className="start-work-where">
                {ahead?.trim()}
                <Cut>
                  <code>{from}</code>
                </Cut>
                {behind}
              </span>
            )}
          </>
        }
      >
        {!(run && isGone) && (
          <Button off={isUnknown} onClick={showChanges}>
            {t("start.work.changes")}
          </Button>
        )}
        {canStop && (
          <Button icon="stop" off={off} busy={busy && asking === null} onClick={pressStop}>
            {t("start.work.stop")}
          </Button>
        )}
      </Subject>
      {state === "running" ? (
        !isUnknown && (
          <p role="status" className="ui-unseen">
            {t("start.work.running")}
          </p>
        )
      ) : (
        <Standing
          state={state}
          run={run}
          letter={part.letter}
          error={last.error}
          buttons={buttons[state]}
        />
      )}
      {refused !== null && asking === null && (
        <p role="alert" className="start-work-refused">
          {refused}
        </p>
      )}
      {parts.length > 1 && (
        <div className="start-work-who">
          <Segmented
            label={t("start.work.who")}
            value={part.call}
            onChoose={onChoose}
            choices={parts.map(({ call: id, tool }) => ({
              id,
              text: (
                <>
                  <AgentMark agent={tool} named />
                  {AGENTS[tool].name}
                </>
              ),
            }))}
          />
        </div>
      )}
      <Talk key={`talk ${part.call}`} said={said} session={session} agent={agent} />
      {!isUnknown && !(run && (GONE.has(state) || state === "interrupted")) && !isPast && (
        <Tell
          key={field}
          field={field}
          part={part}
          session={session}
          after={said.at(-1)?.id ?? 0}
        />
      )}
      {asking !== null && (
        <Ask
          title={t(asking === "stop" ? "start.stop.title" : "start.discard.title")}
          button={t(asking === "stop" ? "start.work.stop" : "start.work.discard")}
          copies={copies}
          busy={busy}
          off={off}
          refused={refused}
          onClose={() => ask(null)}
          onYes={() =>
            void Promise.resolve(asking === "stop" ? stop() : discard()).then(
              (isDone) => isDone && ask(null),
            )
          }
        />
      )}
    </div>
  );
}
