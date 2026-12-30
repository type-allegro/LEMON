// What undoing a set does, and the undo itself (SPEC.md 8.9, docs/desktop.md section 12.8): only what
// `revert.preview` tells, and beside it the newest check of the set.
import { useEffect, useMemo, useState } from "react";
import type {
  ChangeFile,
  RevertPreview,
  RevertTarget,
  ChangeScope,
} from "../../../shared/changes.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import { AGENTS } from "../../base/product.ts";
import { nameIn } from "../../canvas/two/say.ts";
import { compareTexts } from "../../common/code/index.ts";
import { AgentMark, agentName } from "../../kit/AgentMark.tsx";
import { KitButton } from "../../kit/KitButton.tsx";
import { clockTime } from "../../kit/time.ts";
import { t, tc } from "../../l10n/index.ts";
import { checkedAfter, undoAllOf, type Checked } from "../../pro/changes/calc.ts";
import { useRunsWith } from "../../pro/data/index.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { useSend } from "../../say/index.ts";
import { eventsAt } from "../../scene/then.ts";
import { whyNot } from "../../state/problem.ts";
import { keyOf } from "../../state/far.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, Where } from "../../where/index.ts";
import { useTimeline } from "../state.ts";
import { callOf } from "./data.ts";
import { useAt, useFolder, type FolderThere } from "./folder.ts";
import { keepTold, keepUndo, useRevert, useTold, useUndoOf } from "./revert.ts";
import { baseOf, isOwn, nameOf, type DaySet } from "./sets.ts";
import { callThere, useKnownThere } from "./there.ts";
import { ToastButton, type Say } from "./Toast.tsx";
import "./undo.css";

type File = RevertPreview["files"][number];

/** So many names stand in a line. */
const NAMED = 3;

const isAgent = (who: string): who is Tool => who in AGENTS;

/** Up to three names, and how many more. */
function named(paths: readonly string[]): string {
  const more = paths.length - NAMED;
  const first = paths.slice(0, NAMED).map(baseOf).join(", ");
  return more > 0 ? t("undo.named", { paths: first, count: more }) : first;
}

// ---- what it does ------------------------------------------------------------------------------

/** The lines that come back and that go. Null when a text was too large to be told. */
function linesOf(files: readonly File[]): { added: number; removed: number } | null {
  if (files.some(({ cut }) => cut)) return null;
  const signs = files.flatMap(({ current, result }) =>
    compareTexts(current.text ?? "", result?.text ?? "").map(({ sign }) => sign),
  );
  return {
    added: signs.filter((sign) => sign === "+").length,
    removed: signs.filter((sign) => sign === "-").length,
  };
}

function GoesBack({ files }: { files: readonly File[] }) {
  const lines = useMemo(() => linesOf(files), [files]);
  const [first] = files;
  const of = (action: File["action"]) =>
    files.filter((file) => file.action === action).map(({ path }) => path);
  const [deleted, recreated] = [of("delete"), of("recreate")];
  if (!first) return null;
  return (
    <>
      <p>
        <span>
          {files.length === 1
            ? t("timeTabs.undo.file", { file: baseOf(first.path) })
            : t("timeTabs.undo.files", { count: files.length })}
        </span>
        {lines && (
          <em role="img" aria-label={t("parts.counts", lines)}>
            +{lines.added} −{lines.removed}
          </em>
        )}
      </p>
      {deleted.length > 0 && (
        <p>
          <span>{named(deleted)}</span>
          <em>{t("undo.deletes")}</em>
        </p>
      )}
      {recreated.length > 0 && (
        <p>
          <span>{named(recreated)}</span>
          <em>{t("undo.recreates")}</em>
        </p>
      )}
    </>
  );
}

/** Who made the later change that is in the way, once for each. */
function Later({ files }: { files: readonly File[] }) {
  const sides = new Map(
    files.flatMap(({ path, conflict }) =>
      conflict ? [[`${tc(conflict.right.label)} ${path}`, { path, ...conflict.right }]] : [],
    ),
  );
  return [...sides].map(([key, { label, actor, path }]) => (
    <p key={key}>
      <span className="tl-undo-who">
        {actor !== undefined && isAgent(actor) && <AgentMark agent={actor} size={15} />}
        {tc(label)}
      </span>
      <em>{baseOf(path)}</em>
    </p>
  ));
}

/** What the undo does besides. An assumption that the change made can be kept. */
function Besides({
  preview: { pause, staged = [], also },
  kept,
  off,
  turn,
}: {
  preview: RevertPreview;
  /** The assumptions whose box is not as the host set it. */
  kept: ReadonlySet<number>;
  /** Its computer is away. */
  off: boolean;
  turn: (decision: number) => void;
}) {
  return (
    <>
      {also.map(({ kind, text, decision, checked = true }, i) => (
        <p key={i}>
          {kind === "retire" && decision !== undefined ? (
            <label>
              <input
                type="checkbox"
                checked={kept.has(decision) !== checked}
                disabled={off}
                onChange={() => turn(decision)}
              />
              {tc(text)}
            </label>
          ) : (
            <span>{tc(text)}</span>
          )}
        </p>
      ))}
      {pause && (
        <p>
          <span>{t("undo.pause", { count: pause.sessions?.length ?? 1 })}</span>
        </p>
      )}
      {staged.length > 0 && (
        <p>
          <span>{t("undo.staged", { paths: named(staged) })}</span>
        </p>
      )}
    </>
  );
}

// ---- the check ---------------------------------------------------------------------------------

/** The work with the Run of a set, from the computer it is on. */
function useRunOf({ run, far }: DaySet): CodeRun | undefined {
  const folder = useFolder(far);
  const here = useRunsWith(far ? null : run);
  const asked = far && run !== null ? { workspace: far.key, run, limit: 1 } : null;
  const there = useAt(folder, "coderun.list", asked).data?.runs;
  // The answer of a paired computer comes back in keys (ui/state/route.ts).
  const id = run === null ? null : keyOf(far?.place ?? null, run);
  return (far ? there : here)?.find((one) => one.id === id);
}

/**
 * The newest check that began after the last change of the set; for the result of a Run its own check
 * counts too (docs/desktop.md section 12.7). The checks here say nothing of the folder of a paired
 * computer: undefined until those there are known.
 */
function useChecked(set: DaySet, at: number | null): Checked | null | undefined {
  const { at: made } = set;
  const result = useRunOf(set)?.verification;
  const own = useRecorded((recorded) => recorded.model);
  const there = useKnownThere(set.far);
  return useMemo(() => {
    if (there?.events === null) return undefined;
    const model = there ? { ...own, events: [...there.events], calls: [...there.calls] } : own;
    const then = at === null ? model : { ...model, events: eventsAt(model, at) };
    const later = checkedAfter(then, made);
    if (!result || (at !== null && result.at > at) || (later && later.ok !== null)) return later;
    const { passed: ok, testsPassed: passed, testsFailed } = result;
    const tests = passed === null ? null : { passed, total: passed + (testsFailed ?? 0) };
    return { ok, at: result.at, tests };
  }, [result, own, there, made, at]);
}

function saidOf(checked: Checked | null): string {
  if (!checked) return t("changes.set.checks.none");
  const { ok, tests } = checked;
  if (!tests)
    return t(`changes.set.checks.${ok === null ? "untold" : ok ? ("good" as const) : "bad"}`);
  const isOdd = ok === false && tests.passed === tests.total;
  return t(isOdd ? "changes.set.checks.only" : "changes.set.checks.passed", tests);
}

function Check({ set, at }: { set: DaySet; at: number | null }) {
  const checked = useChecked(set, at);
  if (checked === undefined) return null;
  return (
    <p>
      <span>{t("changes.set.checks")}</span>
      <em>
        {saidOf(checked)}
        {checked && `, ${clockTime(checked.at)}`}
      </em>
    </p>
  );
}

// ---- the buttons -------------------------------------------------------------------------------

/**
 * Takes an undo back, if the host does that and has a file to write. As long as nobody knows there is
 * no button.
 */
function Reapply({
  episode,
  set,
  far,
  say,
  inToast = false,
}: {
  episode: number;
  /** `nameOf` the set it was. */
  set: string;
  /** The folder of a paired computer it was undone in. */
  far: FolderThere | undefined;
  say: Say;
  inToast?: boolean;
}) {
  const { preview, ready, busy, refused, apply } = useRevert({ kind: "episode", episode }, far);
  // The toast has no room for a reason: the next one says it.
  useEffect(() => {
    if (inToast && refused) say(refused);
  }, [inToast, refused, say]);
  if (!preview?.ok || preview.files.length === 0) return null;
  const press = async () => {
    if (!(await apply())) return;
    keepUndo(set, null);
    say(far ? t("farFiles.reapplied", { computer: nameIn(far.place) }) : t("timeTabs.reapplied"));
  };
  return inToast ? (
    <ToastButton off={!ready || busy} onClick={() => void press()}>
      {t("timeTabs.reapply")}
    </ToastButton>
  ) : (
    <>
      <KitButton kind="main" off={!ready || busy} onClick={() => void press()}>
        {t("timeTabs.reapply")}
      </KitButton>
      {refused && (
        <p role="alert" className="tl-undo-refused">
          {refused}
        </p>
      )}
    </>
  );
}

/**
 * Tells the agent that made the change that it was undone (docs/inside.md section 3). Where nothing takes
 * a message the line says why. Each undo is told once.
 */
function Tell({
  set,
  name,
  isPart,
  undo,
  say,
}: {
  set: DaySet;
  name: string;
  isPart: boolean;
  /** Which undo of the set it is. */
  undo: number;
  say: Say;
}) {
  const known = useKnownThere(set.far);
  const call = useRecorded(({ model }) =>
    set.far ? callThere(model, set, known?.events ?? null) : callOf(model, set),
  );
  const { way, busy, refused, send } = useSend(call);
  const isThere = useHostReady() && !isAway(set.far?.place ?? null);
  const about = `${nameOf(set)} ${undo}`;
  const isTold = useTold(about);
  if (call === null || isTold) return null;
  if (way === null) {
    const { why } = call.reach;
    return why && <p className="tl-undo-note tl-undo-why">{tc(why)}</p>;
  }
  const agent = agentName(call.agent, true);
  const press = async () => {
    if (!(await send(t(isPart ? "time.tell.part" : "time.tell.undone", { name })))) return;
    keepTold(about);
    say(t("time.tell.sent", { agent }));
  };
  return (
    <>
      <KitButton off={!isThere || busy} onClick={() => void press()}>
        {t("time.tell", { agent })}
      </KitButton>
      {refused !== null && (
        <p role="alert" className="tl-undo-refused">
          {refused}
        </p>
      )}
    </>
  );
}

// ---- all of it ---------------------------------------------------------------------------------

function Ways({
  ways,
  off,
  choose,
  again,
}: {
  ways: RevertPreview["ways"];
  /** Its computer is away. */
  off: boolean;
  choose: (target: RevertTarget) => void;
  again: () => void;
}) {
  if (ways.length === 0) return null;
  return (
    <div className="tl-ways">
      <h4>{t("undo.ways")}</h4>
      {ways.map(({ target, label, effect }, i) => (
        <div key={i}>
          <KitButton small off={off} onClick={() => (target ? choose(target) : again())}>
            {tc(label)}
          </KitButton>
          <span>{tc(effect)}</span>
        </div>
      ))}
    </div>
  );
}

/** The button that undoes. For a paired computer it names the one whose files change. */
function Do({
  far,
  count,
  ...native
}: {
  far: FolderThere | undefined;
  /** So many files, for another way than the whole change. */
  count: number | null;
  off: boolean;
  onClick: () => void;
}) {
  const words = count === null ? t("timeTabs.undo.this") : t("undo.do", { count });
  if (!far)
    return (
      <KitButton kind="main" {...native}>
        {words}
      </KitButton>
    );
  const { name: computer } = far.place;
  return (
    <KitButton
      kind="main"
      className="tl-undo-do"
      aria-label={
        count === null
          ? t("farFiles.undo.this", { computer })
          : t("farFiles.undo.files", { count, computer })
      }
      {...native}
    >
      <span>{words}</span>
      <Where place={far.place} />
    </KitButton>
  );
}

export interface UndoProps {
  set: DaySet;
  name: string;
  /** Null until they are known. */
  files: readonly ChangeFile[] | null;
  scope: ChangeScope;
  /** The person's own edits of the day, if there are any. */
  own: DaySet | null;
  say: Say;
}

export function Undo({ set, name, files, scope, own, say }: UndoProps) {
  const at = useTimeline((chosen) => chosen.at);
  const isThere = useHostReady();
  const { far } = set;
  const isOff = isAway(far?.place ?? null);
  const key = nameOf(set);
  const undone = useUndoOf(key);
  const time = clockTime(set.at);
  /** The set can be undone: it is there, it is not the person's own, and it is now. */
  const can = at === null && !set.reverted && !isOwn(set);
  const whole = useMemo(() => files && undoAllOf(files, scope), [files, scope]);
  /** Another way on than the one the host refused. */
  const [way, setWay] = useState<RevertTarget | null>(null);
  const [turned, setTurned] = useState<ReadonlySet<number>>(new Set());
  const { preview, problem, again, ready, busy, refused, apply } = useRevert(
    can ? (way ?? whole) : null,
    far,
  );

  const press = async () => {
    const retire = preview?.also.flatMap(({ kind, decision, checked = true }) =>
      kind === "retire" && decision !== undefined && turned.has(decision) !== checked
        ? [decision]
        : [],
    );
    const done = await apply(retire);
    if (!done) return;
    const { episode, partial = [] } = done;
    keepUndo(key, { episode, isPart: way !== null || partial.length > 0 });
    setWay(null);
    const said = far ? t("farFiles.undone", { computer: nameIn(far.place) }) : t("timeTabs.undone");
    say(
      partial.length > 0 ? `${said}. ${t("undo.left", { paths: named(partial) })}` : said,
      <Reapply episode={episode} set={key} far={far} say={say} inToast />,
    );
  };
  const turn = (decision: number) =>
    setTurned((before) => {
      const next = new Set(before);
      if (!next.delete(decision)) next.add(decision);
      return next;
    });

  const on = far && (
    <p className="tl-undo-on">
      <Where place={far.place} />
    </p>
  );
  if (!can) {
    const back = Math.max(0, ...(files ?? []).map(({ reverted }) => reverted?.at ?? 0));
    const isBack = set.reverted && back > 0;
    return (
      <div className="tl-undo">
        <h3>{isBack ? t("timeTabs.undone.head", { time: clockTime(back) }) : `${time} ${name}`}</h3>
        {on}
        {isBack && <p className="tl-undo-note">{name}</p>}
        {isOwn(set) && <p className="tl-undo-note">{t("timeTabs.own.note")}</p>}
        {!isOwn(set) && !set.reverted && (
          <div className="tl-undo-rows">
            <Check set={set} at={at} />
          </div>
        )}
        <div className="tl-undo-answers">
          {at === null && set.reverted && undone?.isPart === false && (
            <Reapply episode={undone.episode} set={key} far={far} say={say} />
          )}
          {at === null && set.reverted && files !== null && !isOwn(set) && (
            <Tell set={set} name={name} isPart={false} undo={back} say={say} />
          )}
        </div>
      </div>
    );
  }

  /** Nothing of it can be taken back, and the host said why. */
  const stands =
    whole === null
      ? files?.flatMap(({ revertable }) => (revertable === true ? [] : [revertable]))[0]
      : undefined;
  const refusal = stands ?? (preview && !preview.ok ? preview.refusal : null);
  return (
    <div className="tl-undo">
      <h3>{way && preview ? tc(preview.title) : t("timeTabs.undo.head", { time })}</h3>
      {on}
      {/* A refusal that comes, and another preview, are read out. */}
      <div className="tl-undo-rows" aria-live="polite">
        {refusal && (
          <p>
            <span>{tc(refusal)}</span>
          </p>
        )}
        {preview?.ok && <GoesBack files={preview.files} />}
        {preview && !preview.ok && <Later files={preview.files} />}
        {preview && <Besides preview={preview} kept={turned} off={isOff} turn={turn} />}
        {way === null && <Check set={set} at={null} />}
      </div>
      {(refused ?? (problem && whyNot(problem))) && (
        <p role="alert" className="tl-undo-refused">
          {refused ?? (problem && whyNot(problem))}
        </p>
      )}
      {preview && !preview.ok && (
        <Ways ways={preview.ways} off={isOff} choose={setWay} again={again} />
      )}
      <div className="tl-undo-answers">
        {!refusal && (
          <Do
            far={far}
            count={way && preview ? preview.files.length : null}
            off={!ready || busy}
            onClick={() => void press()}
          />
        )}
        {way && <KitButton onClick={() => setWay(null)}>{t("timeTabs.back")}</KitButton>}
        {undone?.isPart && <Tell set={set} name={name} isPart undo={undone.episode} say={say} />}
      </div>
      <p className="tl-undo-note">
        {isThere && isOff && far ? (
          <span>{t("farFiles.undo.away", { computer: nameIn(far.place) })}</span>
        ) : isThere ? (
          <>
            {!refusal && <span>{t("timeTabs.undo.stays")}</span>}
            {own && <span>{t("timeTabs.undo.own", { time: clockTime(own.at) })}</span>}
          </>
        ) : (
          <span>{t("timeTabs.undo.away")}</span>
        )}
      </p>
    </div>
  );
}
