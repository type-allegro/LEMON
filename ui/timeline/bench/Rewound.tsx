// The right column at an earlier moment (SPEC.md 8.7): how far the plan was then and is now, what
// going back there would undo, and the button that does it. The files go back, and nothing else: the
// conversations, the plan and what was recorded stay (docs/canvas-timeline.md section 6). The button
// beside it makes a branch of the same files and leaves the folder alone (Branch.tsx).
//
// Two computers that work in one repository are two folders. What was done on a paired one stands in a
// part of its own below that of this computer, with its own buttons: its host says what an undo there
// would do and does it, and one press goes back in one folder (section 15.5).
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import type { AppEvent } from "../../../shared/app.ts";
import { announce } from "../../base/Announcer.tsx";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { nameIn } from "../../canvas/two/say.ts";
import { useDeed } from "../../git/deed.ts";
import { useAsked, useFolders, useNews, useOneOfSeveral, useReady } from "../../git/folder.ts";
import { namedOf } from "../../git/Part.tsx";
import { AgentMark, clockTime, KitButton, type KitButtonProps, type Who } from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t, tc } from "../../l10n/index.ts";
import { undoAllOf } from "../../pro/changes/calc.ts";
import { useRecorded } from "../../pro/data/index.ts";
import type { SceneStep } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useDecision } from "../../state/decide.ts";
import { isByKeys } from "../../state/focus.ts";
import { folderOf } from "../../state/keyed.ts";
import { whyNot } from "../../state/problem.ts";
import { isAway, usePlace, Where, whereText } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { Branch, HEIGHT, tellMade, useBranch } from "./Branch.tsx";
import { useShown, useWork } from "./data.ts";
import { whoIs } from "./files.ts";
import { useLocal } from "./local.ts";
import { toNow } from "./moves.ts";

/** The line passes many moments: only one it rests at is asked about. */
const REST_MS = 400;

/** The moment once it has been the same for a while and the line does not run. */
function useResting(at: number): number | null {
  const playing = useTimeline((chosen) => chosen.playing);
  const [resting, setResting] = useState<number | null>(null);
  useEffect(() => {
    if (playing) return;
    const timer = setTimeout(() => setResting(at), REST_MS);
    return () => clearTimeout(timer);
  }, [at, playing]);
  return resting === at && !playing ? resting : null;
}

// ---- what is lost ------------------------------------------------------------------------------

export interface Lost {
  id: string;
  who: Who | null;
  /** Null for work on no step. */
  name: string | null;
  at: number;
}

/** What is lost in one folder. */
export interface LostIn {
  /** The project of a paired computer by its key, null for the folder here. */
  folder: string | null;
  lost: Lost[];
  /** When a file was saved there last, 0 where none was after the moment. */
  saved: number;
}

/**
 * The work whose files would go back, by the folder it was done in: that of this computer first, also
 * without any, then those of paired computers that have some. Of each step it is the last time a file was
 * saved there after the moment, or when the step ended if that was later. Work on no step is told by who
 * did it. The first to end stands first. `went` says of a folder there up to which time what was saved in
 * it went back already.
 */
export function lostSince(
  events: readonly AppEvent[],
  steps: readonly Pick<SceneStep, "id" | "name" | "ended">[],
  at: number,
  went: Readonly<Record<string, number>> = {},
): LostIn[] {
  const own = { lost: new Map<string, Lost>(), saved: 0 };
  const all = new Map([["", own]]);
  for (const { id: event, kind, ok, until, step: on, actor } of events) {
    if (kind !== "edit" || ok === false || until === null || until <= at) continue;
    // The key of an event says which folder it was done in.
    const folder = folderOf(event, "");
    const those = all.get(folder) ?? { lost: new Map<string, Lost>(), saved: 0 };
    all.set(folder, those);
    those.saved = Math.max(those.saved, until);
    if (until <= (went[folder] ?? 0)) continue;
    const { lost } = those;
    const step = steps.find(({ id }) => id === on);
    const who = whoIs(actor);
    const id = step?.id ?? `:${actor}`;
    const last = Math.max(until, step?.ended ?? 0, lost.get(id)?.at ?? 0);
    lost.set(id, { id, who: who ?? lost.get(id)?.who ?? null, name: step?.name ?? null, at: last });
  }
  return [...all].map(([folder, { lost, saved }]) => ({
    ...{ folder: folder || null, saved },
    lost: [...lost.values()].sort((a, b) => a.at - b.at),
  }));
}

/**
 * The folders of paired computers that went back from here: by the moment and the key of the project, when
 * the last of those files was saved. The window stays at the moment, so its list would name them again.
 */
const useWent = create<Record<number, Readonly<Record<string, number>>>>(() => ({}));

// ---- the height --------------------------------------------------------------------------------

/** So high is everything in the column but the list, and so high a line of it. */
const AROUND = 224;
const LINE = 25;
/** And a sentence that says why something cannot be done, in two lines. */
const SAID = 47;
/** The part of a paired computer without its list. */
const THERE = 88;
/** So much lower is all of it with the percentage in the head and less room between the lines. */
const TIGHT = 85;
/** Over the large timeline a list there stands beside its buttons, which are as high as so many lines. */
const BESIDE = 2;

/**
 * How many lines the list of each folder has in `room`. Each has one at least, and the short ones are
 * whole before a long one has more than they do. `isTight`: without it some would have less than two.
 */
export function linesIn(
  room: number,
  wanted: readonly number[],
): { lines: number[]; isTight: boolean } {
  const isTight = room < LINE * wanted.reduce((sum, want) => sum + Math.min(2, want), 0);
  const lines = wanted.map(() => 1);
  let left = Math.floor((room + (isTight ? TIGHT : 0)) / LINE) - lines.length;
  for (; left > 0; left -= 1) {
    const [next] = lines
      .flatMap((has, of) => (has < wanted[of]! ? [{ of, has, want: wanted[of]! }] : []))
      .sort((a, b) => a.has - b.has || a.want - b.want);
    if (!next) break;
    lines[next.of]! += 1;
  }
  return { lines, isTight };
}

interface LostListProps {
  lost: readonly Lost[];
  /** So many lines have room. */
  most: number;
  /** How many more there are stands behind the last step and has no line of its own. */
  isShort: boolean;
}

function LostList({ lost, most, isShort }: LostListProps) {
  const seen = lost.length > most ? lost.slice(0, isShort ? most : most - 1) : lost;
  const more = lost.length > seen.length && (
    <span>{t("time.past.more", { count: lost.length - seen.length })}</span>
  );
  return (
    <div className="tl-lst">
      {lost.length === 0 && <p>{t("time.past.none")}</p>}
      {seen.map(({ id, who, name, at }, i) => (
        <p key={id}>
          {who && <AgentMark agent={who} size={14} />}
          <Cut>{name ?? t(who === "me" ? "time.past.own" : "time.past.other")}</Cut>
          {isShort && i === seen.length - 1 && more}
          <em>{clockTime(at)}</em>
        </p>
      ))}
      {!isShort && more && <p>{more}</p>}
    </div>
  );
}

// ---- one folder --------------------------------------------------------------------------------

/**
 * What an undo of everything since the moment would do in a folder, and the branch that is made of the
 * same files. `folder` is the project here, or the one of a paired computer by its key: then its host is
 * asked, and what it said stays while it is away.
 */
export function useUndo(folder: string | null, at: number, isLosing: boolean) {
  const place = usePlace(folder);
  const ready = useReady(folder);
  const changed = useNews(folder ?? "");
  const resting = useResting(at);
  const scope = resting === null ? null : { since: Math.floor(resting) + 1 };
  const workspace = isLosing && (ready || place !== null) ? folder : null;
  const list = useAsked(
    folder ?? "",
    "changes.list",
    workspace !== null && scope ? { workspace, scope } : null,
    { changed },
  );
  const target = list.data && scope ? undoAllOf(list.data.files, scope) : null;
  const preview = useAsked(
    folder ?? "",
    "revert.preview",
    workspace !== null && target ? { workspace, target } : null,
    { changed },
  );
  const branch = useBranch(folder, at);
  /** The moment at which a branch was asked for last, after which only what came of that is said. */
  const [branched, setBranched] = useState<number | null>(null);
  const isBranched = branched === at;
  const undo = preview.data;
  const problem = list.problem ?? preview.problem;

  async function makeBranch(): Promise<void> {
    if (!undo?.ok || folder === null || branch.busy) return;
    const { id, digest } = undo;
    const outcome = await branch.press({ project: folder, preview: id, digest }, (made) =>
      tellMade(made, place),
    );
    if (outcome !== "unsent") setBranched(at);
    // The next press goes out with what an undo would do by then.
    if (outcome === "refused") preview.again();
  }

  /** What came of the last press, else why nothing can be done. `back` is the undo itself. */
  function whyOf(back: { busy: boolean; refused: string | null }): string | null {
    const refused = isBranched ? branch.refused : (back.refused ?? branch.refused);
    return (
      (back.busy || branch.busy ? null : refused) ??
      (undo?.refusal ? tc(undo.refusal) : null) ??
      (problem && whyNot(problem))
    );
  }

  return {
    ...{ place, ready, resting, undo, branch, isBranched, makeBranch, whyOf },
    /** So many conversations are paused first. */
    paused: undo?.pause ? (undo.pause.sessions?.length ?? 1) : 0,
    /** Asks once more what an undo would do. */
    again: preview.again,
    /** What came of an earlier press for a branch is not said any more. */
    leaveBranch: () => setBranched(null),
  };
}
type Undoing = ReturnType<typeof useUndo>;

function Notes({ paused, why }: { paused: number; why: string | null }) {
  return (
    <>
      {paused > 0 && <p className="tl-pn">{t("undo.pause", { count: paused })}</p>}
      {why !== null && (
        <p className="tl-pn" role="status">
          {why}
        </p>
      )}
    </>
  );
}

/** `off`: something else is being done in the folder. */
function NewBranch({
  of: { ready, undo, branch, makeBranch },
  off,
  ...native
}: KitButtonProps & { of: Undoing }) {
  return (
    <KitButton
      {...native}
      off={!ready || off || !undo?.ok}
      // It keeps the focus while it waits.
      aria-busy={branch.busy || undefined}
      aria-disabled={branch.busy || undefined}
      onClick={() => void makeBranch()}
    >
      {t(branch.busy ? "time.branch.busy" : "time.branch.here")}
    </KitButton>
  );
}

// ---- the folder of a paired computer -----------------------------------------------------------

export interface ThereProps {
  /** The project there, by its key. */
  folder: string;
  at: number;
  /** Empty once all of it went back. */
  lost: readonly Lost[];
  /** So many lines of its list have room. */
  most: number;
  /** The lists share the height of the column (`LostList`). */
  isShort: boolean;
  /** Hears how high what stands in it is besides `THERE` and the list. */
  tell: (folder: string, height: number) => void;
}

/**
 * The part of a folder there. The window stays at the moment after its files went back: only they are as
 * they were then, and the folder here is not.
 */
export function There({ folder, at, lost, most, isShort, tell }: ThereProps) {
  const undoing = useUndo(folder, at, lost.length > 0);
  const { place, ready, undo, branch, isBranched, paused, whyOf } = undoing;
  const back = useDeed(`time.back:${folder}:${at}`, "revert.apply", folder);
  const project = useOneOfSeveral(folder);
  const box = useRef<HTMLDivElement>(null);
  const answers = useRef<HTMLDivElement>(null);
  const since = useId();
  /** How often something came of a press on the button that goes back. */
  const [came, setCame] = useState(0);
  const away = isAway(place);
  const isBack = lost.length === 0;
  const why = whyOf(back);

  const more =
    (paused > 0 ? SAID : 0) +
    (why === null ? 0 : SAID) +
    (away ? SAID : 0) +
    (branch.answer ? HEIGHT : 0);
  useLayoutEffect(() => tell(folder, more), [tell, folder, more]);
  // The whole part comes into view. A low column has no room for it: there the buttons do, and what came
  // of the press is said right above them.
  useLayoutEffect(() => {
    if (came === 0) return;
    for (const { current } of [box, answers]) current?.scrollIntoView({ block: "nearest" });
  }, [came]);
  // Both buttons are off then: the focus stays in the part.
  useLayoutEffect(() => {
    if ((away || isBack) && box.current?.contains(document.activeElement))
      box.current.focus({ preventScroll: true, focusVisible: isByKeys() });
  }, [away, isBack]);
  // That the link was lost under a press is what the line of the computer says until it is back.
  useLayoutEffect(() => {
    if (!away) return;
    for (const { problem, forget } of [back, branch]) if (problem?.kind === "away") forget();
  }, [away, back.problem, branch.problem]);

  if (!place) return null;
  const { name: computer } = place;
  const went = t("farBack.went", { time: clockTime(at), computer: nameIn(place) });
  /** With the project where the computer has several folders of the repository. */
  const named = (text: string) => (project ? `${text}, ${namedOf(project)}` : text);
  const about = away ? since : undefined;

  async function goBack(): Promise<void> {
    if (!undo?.ok || back.busy || branch.busy) return;
    const { id, digest } = undo;
    undoing.leaveBranch();
    const asked = { workspace: folder, preview: id, digest, retire: [] };
    const outcome = await back.press(asked, () => {
      const { events } = useRecorded.getState().model;
      const { saved = 0 } = lostSince(events, [], at).find((one) => one.folder === folder) ?? {};
      useWent.setState((all) => ({ [at]: { ...all[at], [folder]: saved } }));
      announce(went);
    });
    if (outcome === "refused") undoing.again();
    if (outcome !== "unsent") setCame((times) => times + 1);
  }

  return (
    <div
      ref={box}
      className="tl-rw-there"
      role="group"
      tabIndex={-1}
      aria-label={named(t("farBack.part", { computer }))}
      data-away={away ? "" : undefined}
    >
      <p className="tl-rw-where">
        <Where place={place} />
        {project && (
          <span>
            {project.name}
            {project.above && <small>{project.above}</small>}
          </span>
        )}
      </p>
      {isBack ? <p className="tl-pn">{went}</p> : <LostList {...{ lost, most, isShort }} />}
      <Notes {...{ paused, why }} />
      {away && (
        <p id={since} className="tl-pn">
          {whereText({ ...place, name: nameIn(place) })}
        </p>
      )}
      <div ref={answers} className="tl-answers">
        <KitButton
          small
          off={!ready || branch.busy || isBack || !undo?.ok}
          // It keeps the focus while it waits.
          aria-busy={back.busy || undefined}
          aria-disabled={back.busy || undefined}
          aria-label={named(t("farBack.go", { computer }))}
          aria-describedby={about}
          onClick={() => void goBack()}
        >
          {t("time.past.go")}
        </KitButton>
        <NewBranch
          of={undoing}
          small
          off={back.busy || isBack}
          aria-label={named(
            t(branch.busy ? "farBack.branch.busy" : "farBack.branch", { computer }),
          )}
          aria-describedby={about}
        />
      </div>
      {branch.answer && <Branch made={branch.answer} isNew={isBranched} place={place} />}
    </div>
  );
}

// ---- the column --------------------------------------------------------------------------------

export function Rewound({ at, height }: { at: number; height: number }) {
  const { project } = useWork();
  const events = useRecorded((recorded) => recorded.model.events);
  const then = useShown((scene) => scene?.percent?.value ?? null);
  const now = useScene("events", (scene) => scene?.percent?.value ?? null);
  const steps = useScene("events", (scene) =>
    scene?.steps.map(({ id, name, ended }) => ({ id, name, ended })),
  );
  const went = useWent((all) => all[at]);
  const all = useMemo(() => lostSince(events, steps ?? [], at, went), [events, steps, at, went]);
  const lost = all.find(({ folder }) => folder === null)!.lost;
  /** In the order in which every screen has them, whichever of them was worked in first. */
  const there = useFolders(project).flatMap(
    ({ key }) => all.find((one) => one.folder === key) ?? [],
  );

  const undoing = useUndo(project, at, lost.length > 0);
  const { ready, resting, undo, branch, isBranched, paused, whyOf } = undoing;
  const back = useDecision(`time.back:${project}:${resting}`);
  const why = ready ? whyOf(back) : null;

  /** What the list can have: the buttons stay in view, and so does what came of them. */
  const room = height - AROUND - (branch.answer ? HEIGHT : 0) - (why === null ? 0 : SAID);
  /** The same of each folder there, which knows it itself. */
  const [more, setMore] = useState<Readonly<Record<string, number>>>({});
  const tell = useCallback(
    (folder: string, height: number) =>
      setMore((known) => (known[folder] === height ? known : { ...known, [folder]: height })),
    [],
  );
  const wide = useTimeline((chosen) => chosen.wide);
  const isNarrow = useNarrowWindow();
  const isCard = wide && !isNarrow;
  const isShort = there.length > 0 && !isCard;
  const least = Math.max(3, Math.floor(room / LINE));
  const { lines, isTight } = isShort
    ? linesIn(
        there.reduce(
          (left, { folder }) => left - THERE - (more[folder!] ?? 0),
          room - (paused > 0 ? SAID : 0),
        ),
        [lost, ...there.map((one) => one.lost)].map(({ length }) => Math.max(1, length)),
      )
    : { lines: [least, ...there.map(() => BESIDE)], isTight: false };

  async function goBack(): Promise<void> {
    if (!undo?.ok || project === null) return;
    const { id, digest } = undo;
    const params = { workspace: project, preview: id, digest, retire: [] };
    undoing.leaveBranch();
    if (!(await back.send("revert.apply", params))) return;
    announce(t("time.past.went", { time: clockTime(at) }));
    toNow();
    useLocal.setState({ went: at });
    useTimeline.getState().set({ right: "turn" });
  }

  const percent = then !== null && (
    <div className="tl-rwp">
      <b>
        {then}
        <i>%</i>
      </b>
      {now !== null && <p>{t("time.past.now", { percent: now })}</p>}
    </div>
  );
  // The head of a narrow window has no room for it.
  const isInHead = isTight && !isNarrow;
  return (
    <>
      <div className="tl-ptab">
        <b className="tl-ptab-title">{t("time.past", { time: clockTime(at) })}</b>
        {isInHead && percent}
        <button type="button" className="tl-linkb tl-ptab-end" onClick={toNow}>
          {t("time.past.back")}
        </button>
      </div>
      <div className={names("tl-rbody tl-rw", isTight && "tl-rw-tight")}>
        {!isInHead && percent}
        <h4 className="tl-h4">{t("time.past.loses")}</h4>
        <LostList {...{ lost, isShort }} most={lines[0]!} />
        <p className="tl-pn">{t(ready ? "time.past.stays" : "time.past.away")}</p>
        <Notes {...{ paused, why }} />
        <div className="tl-answers">
          <KitButton
            kind="dark"
            off={back.off || back.busy || branch.busy || !undo?.ok}
            onClick={() => void goBack()}
          >
            {t("time.past.go")}
          </KitButton>
          <NewBranch of={undoing} off={back.busy} />
        </div>
        {branch.answer && <Branch made={branch.answer} isNew={isBranched} />}
        {there.map((one, i) => (
          <There
            key={one.folder}
            {...{ at, isShort, tell }}
            folder={one.folder!}
            lost={one.lost}
            most={lines[i + 1]!}
          />
        ))}
      </div>
    </>
  );
}
