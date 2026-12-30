// Applying the result of work in copies (docs/canvas-timeline.md section 14, docs/desktop.md section
// 12.8), as the canvas and the timeline both show it. The host says what would change and changes
// nothing; the answer goes out with the digest of that, once.
import { useEffect, useMemo, useState } from "react";
import type { AppRequest, ChangeSet } from "../../../shared/app.ts";
import type { CodeRun, CodeRunFileChange } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import { useReply, type Reply } from "../../cards/use.ts";
import { fieldOf } from "../../common/asks/answers.ts";
import { checksOf } from "../../common/asks/apply.tsx";
import { useAbout, useBranch } from "../../common/asks/use.ts";
import { agentName } from "../../kit/AgentMark.tsx";
import { clockTime } from "../../kit/time.ts";
import { tell } from "../../kit/Toast.tsx";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useRunsWith } from "../../pro/data/asked.ts";
import { taskName } from "../../pro/data/names.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import {
  failureOf,
  newestOf,
  restOf,
  stateOf,
  type RestAt,
  type WorkState,
} from "../../pro/start/calc/work.ts";
import { dayStart, momentText } from "../../pro/timeline/calc/index.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useData } from "../../state/data.ts";
import { useDecision, useDecisions } from "../../state/decide.ts";
import { useCommand } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import {
  appliedOf,
  chosenOf,
  earlierOf,
  groupsOf,
  ownFiles,
  restText,
  shortNames,
  sumOf,
  takenOf,
  type Choice,
  type Earlier,
} from "./calc.ts";
import {
  forgetMoved,
  keepMoved,
  NO_MOVED,
  useKept,
  type ApplyRequest,
  type Approved,
} from "./done.ts";
import { useDiscard } from "./Rest.tsx";

export type { ApplyRequest };
const isApply = (request: AppRequest | undefined): request is ApplyRequest =>
  request?.detail.kind === "apply";

/** The host tells of a request only for some seconds after it ended, and the view stays longer. */
let last: { page: string; request: ApplyRequest } | null = null;

/**
 * The request of a rest, as the host will ask it or has asked it. While the rest is checked, when it does
 * not fit the folder and when it is over, there is none, and all that the page shows is in the Run.
 */
function requestOf(run: CodeRun, changes: readonly CodeRunFileChange[]): ApplyRequest {
  const tools = [...new Set(run.agents.map(({ tool }) => tool as Tool))];
  const { id, workspace, title, rest, updatedAt } = run;
  const files =
    changes.length > 0
      ? changes
      : (rest?.files ?? []).map((path) => ({ path, added: 0, removed: 0 }));
  return {
    ...{ id, project: workspace, kind: "apply", via: "run", call: null, session: null },
    ...{ agent: tools[0] ?? "claude-code", ...(tools.length > 1 && { agents: tools }) },
    ...{ subagent: null, step: null, at: updatedAt, where: "window", can: [], offers: [] },
    title: { code: "ask.title.applyRest", args: { title }, text: title },
    detail: {
      ...{ kind: "apply", run: id, changed: false, shared: null, blocked: null, checks: null },
      files: files.map(({ path, added, removed }) => ({ path, added, removed, reason: null })),
      ...(rest && { rest }),
    },
    ...{ state: "ended", ended: null },
  };
}

/** The files of a result and the Run that has their lines. */
interface Source {
  run: string;
  changes: readonly CodeRunFileChange[];
}

/**
 * A rest has no lines of its own before it is on the folder, and none when it does not fit there: until
 * then they are those of the result it was left out of.
 */
function sourceOf(runs: readonly CodeRun[], { id, merge, rest }: CodeRun): Source {
  const from =
    rest && merge.changes.length === 0 ? runs.find((one) => one.id === rest.of) : undefined;
  return from && rest
    ? { run: from.id, changes: from.merge.changes.filter(({ path }) => rest.files.includes(path)) }
    : { run: id, changes: merge.changes };
}

/** How a rest stands while no request of it is open and it is not applied. */
export interface Stand {
  /** Checked or repaired, nothing to answer; blocked, with a reason; or discarded. */
  is: "checking" | "blocked" | "discarded";
  title: string;
  why: string | null;
  /** What has the host look at it again. */
  again: "coderun.recheck" | "coderun.resume" | null;
}

/** What the host says of a rest that it could not put on the folder, or whose check failed. */
function reasonOf(run: CodeRun): string | null {
  const { what, check } = failureOf(run, null);
  if (check) return t("ask.checks.failed", { command: check.command });
  return what && tc(what);
}

function standOf(run: CodeRun, ended: AppRequest["ended"]): Stand {
  // Without a conversation of its own no agent works in it: only the checks run.
  const worker = run.agents.find(({ session }) => session !== null);
  const state: WorkState = stateOf({
    ...{ run, letter: null, call: null, asked: false, isPast: worker === undefined },
  });
  const checking = { is: "checking", why: null, again: null } as const;
  const blocked = { is: "blocked", title: t("apply.rest.blocked") } as const;
  switch (state) {
    case "discarded":
    case "stopped":
    case "stopping": {
      const time = momentText(run.updatedAt, currentLanguage(), Date.now());
      const why = t("apply.rest.discarded", { count: run.rest?.files.length ?? 0, time });
      return { is: "discarded", title: t("apply.rest.gone"), why, again: null };
    }
    case "failed":
      return { ...blocked, why: reasonOf(run), again: "coderun.recheck" };
    case "waiting":
      return { ...blocked, why: t("start.work.waiting"), again: "coderun.recheck" };
    case "interrupted":
    case "paused":
      return { ...blocked, why: t(`start.work.${state}`), again: "coderun.resume" };
    case "applying":
      return { ...checking, title: t("start.work.applying") };
    case "running":
      if (worker) {
        const agent = agentName(worker.tool, true);
        return { ...checking, title: t("start.work.repairing", { agent }) };
      }
  }
  // It was answered, and the host tells of its Run a moment later.
  if (state === "ready" && ended) return { ...checking, title: tc(ended.text) };
  // It passed, and the request to apply it comes a moment later.
  return { ...checking, title: t("start.work.checking") };
}

export interface Result {
  request: ApplyRequest;
  /** The Run it is the result of. Null until the host told of it. */
  run: CodeRun | null;
  isOpen: boolean;
  /** `files` null: the host has not said yet which. */
  applied: { at: number; files: readonly string[] | null } | null;
  /** The result is put on the folder as it is now and checked there. */
  isChecking: boolean;
  /** Of a rest that cannot be answered now. */
  stand: Stand | null;
  /** What became of the files that this approval left out. */
  rest: RestAt | null;
  /** Null until the host told of the Run. */
  source: Source | null;
}

/**
 * The result that the view of the request `page` shows. One that is checked again goes on in another Run.
 * A rest is shown by its Run too, for which the host has no request while it cannot be applied. Null
 * when there is none, undefined while that is not known.
 */
export function useResult(page: string | null): Result | null | undefined {
  const requests = useData((data) => data.requests);
  const own = requests.find(({ id }) => id === page);
  const first = isApply(own) ? own : last?.page === page ? last.request : null;
  const asked = first?.detail.run ?? (own ? null : page);
  const runs = useRunsWith(asked);
  const run = asked !== null && runs ? newestOf(runs, asked) : null;
  const told = requests.find(
    (one): one is ApplyRequest => isApply(one) && one.detail.run === (run?.id ?? first?.detail.run),
  );
  const source = useMemo(() => (runs && run ? sourceOf(runs, run) : null), [runs, run]);
  const made = useMemo(
    () => (run?.rest && source ? requestOf(run, source.changes) : null),
    [run, source],
  );
  const request = told ?? (first && first.detail.run === run?.id ? first : (made ?? first));
  useEffect(() => {
    if (page !== null && request) last = { page, request };
  }, [page, request]);
  if (!request) return asked !== null && !runs ? undefined : null;
  const { ended } = request;
  const isOpen = told?.state === "open";
  const applied = run?.applied ?? (ended?.how === "allowed" ? { at: ended.at, files: null } : null);
  const stands =
    run && run.id !== request.detail.run
      ? stateOf({ run, letter: null, call: null, asked: false, isPast: true })
      : null;
  return {
    ...{ request, run, isOpen, applied: isOpen ? null : applied },
    // It passed, and the request to apply it comes a moment later.
    isChecking: !isOpen && (stands === "checking" || stands === "ready"),
    stand: run?.rest && !isOpen && !applied ? standOf(run, ended) : null,
    rest: run?.applied && runs ? restOf(runs, run.id) : null,
    source,
  };
}

/** What was looked at before it is applied. */
export interface Row {
  id: string;
  /** Null: something to know, neither good nor bad. */
  ok: boolean | null;
  title: string;
  note?: string;
}

const NO_SETS: readonly ChangeSet[] = [];
const NO_PLAN = { steps: [], features: [] };
/** What the files are put in order by. Its own words say when it is another one. */
const planOf = (scene: Scene | null) => {
  if (!scene) return NO_PLAN;
  const { steps, features } = scene;
  return { steps, features };
};

/** So many names stand in one sentence. */
const NAMED = 8;
function namesOf(files: readonly { path: string }[]): string {
  const all = shortNames(files.map(({ path }) => path));
  const names = all.slice(0, NAMED).join(", ");
  const count = all.length - NAMED;
  return count > 0 ? t("apply.page.files.more", { files: names, count }) : names;
}

/** After so long a question that is still out is told. */
const SLOW_MS = 400;
function useSlow(waits: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [waits]);
  return waits && slow;
}

export interface NamedEarlier extends Earlier {
  name: string;
}

/** The refusal of an approval that a folder stands where the result writes a file. */
const IN_PLACE = "run.refused.folderInPlace";
/**
 * Whether the last approval was refused for that: the same one can move the folders aside. It is so until
 * another refusal comes, so that the button stays under the hands while its approval is out.
 */
export function useInPlace(request: string): boolean {
  const problem = useDecisions((all) => all[request]?.problem ?? null);
  const [was, setWas] = useState(false);
  const is = problem ? problem.code === IN_PLACE : was;
  if (is !== was) setWas(is);
  return is;
}

export interface Approval {
  run: string;
  digest: string;
  /** A part of the result; absent for all of it. */
  files?: string[];
  aside?: true;
}

/** Sends an approval with the button of this name, and keeps where its folders went. */
export const approveBy = (
  reply: Reply,
  button: "allow" | "aside",
  approval: Approval,
  onApplied?: (approved: Approved) => void,
): void =>
  reply.press(button, async () => {
    const taken = await reply.send("coderun.approve", approval);
    if (!taken) return null;
    keepMoved(approval.run, taken.answer.moved);
    onApplied?.(taken.answer);
    return taken;
  });

export interface ApplyingOptions {
  /** An earlier moment is on screen: nothing can be applied from there. */
  past?: boolean;
  /** Leaves the view. */
  leave: () => void;
  /** What is said when it is put off. */
  later: "apply.page.later.canvas" | "apply.page.later.timeline";
  /** Shows the result of this Run in the place of this one. */
  show: (run: string) => void;
  onApplied?: (request: ApplyRequest, approved: Approved) => void;
}

export function useApplying(
  { request, run, isOpen, applied, stand, rest, source }: Result,
  { past = false, leave, later, show, onApplied }: ApplyingOptions,
) {
  const { id, can, at, detail } = request;
  const { blocked, checks } = detail;
  const shared = detail.shared ?? [];
  const reply = useReply(id);
  // It can be checked as often as the person likes: each time is a decision of its own.
  const [checked, setChecked] = useState(0);
  const check = useDecision(`${id}:recheck:${checked}`);
  const isInPlace = useInPlace(id);
  const moved = useKept((kept) => kept.moved[detail.run]) ?? NO_MOVED;
  // Until the person leaves the page.
  useEffect(() => () => forgetMoved(detail.run), [detail.run]);
  const ownRest = detail.rest ?? run?.rest ?? null;
  const isGone = stand?.is === "discarded";
  const mayDiscard = isOpen || stand?.is === "blocked";
  const discard = useDiscard(mayDiscard ? ownRest : null, detail.run, reply);
  const [choice, setChoice] = useState<Choice>({});
  const branch = useBranch(request);
  const title = useAbout(request) ?? tc(request.title);
  const project = useData(
    ({ projects }) => projects.find((one) => one.id === request.project)?.name ?? "",
  );
  const plan = useScene("events", planOf);
  const number = useScene(
    "events",
    (scene) => scene?.requests.find((one) => one.id === id)?.number ?? null,
  );
  const model = useRecorded((recorded) => recorded.model);
  const changed = useRecorded((recorded) => recorded.changed);
  const { data: day } = useLoaded(
    "app.changes",
    { project: request.project, since: dayStart(at) },
    { changed },
  );
  const sets = day?.sets ?? NO_SETS;

  // Both questions are the preview: of the whole result, and of the part that is chosen.
  const mayApply = isOpen && blocked === null && can.includes("allow");
  const news = { changed: `${at} ${detail.files.length} ${reply.refused ?? ""}` };
  const ofRun = { run: detail.run };
  const whole = useLoaded("coderun.preview", mayApply ? ofRun : null, news);
  const merged = run?.id === detail.run ? (source?.changes ?? []) : [];
  const files = whole.data?.files ?? (merged.length > 0 ? merged : detail.files);
  const inFolder = applied?.files;
  const groups = useMemo(() => {
    const all = groupsOf(files, plan, sets, model.events, title);
    return inFolder ? takenOf(all, inFolder) : all;
  }, [files, plan, sets, model, title, inFolder]);
  const chosen = inFolder ? appliedOf(groups, inFolder) : chosenOf(groups, choice, shared);
  const taken = new Set(chosen.files.map(({ path }) => path));
  const paths = files.flatMap(({ path }) => (taken.has(path) ? [path] : []));
  const isPart = chosen.left.length > 0;
  const isNone = paths.length === 0;
  const part = useLoaded(
    "coderun.preview",
    mayApply && isPart && !isNone ? { ...ofRun, files: paths } : null,
    news,
  );
  const preview = isPart ? part : whole;
  const own = ownFiles(preview.data?.changed);

  const earlier = earlierOf(sets, detail.run, plan, files).map((one): NamedEarlier => ({
    ...one,
    name: taskName(model, one.task),
  }));
  // Before the host has checked a rest there is nothing to say of the checks, and after it the reason.
  const rows =
    isOpen || !ownRest || request.ended
      ? rowsOf(request, run, branch, own, earlier.at(-1)?.at ?? null)
      : [];
  const bad = rows.find(({ ok }) => ok === false);

  const isReading = mayApply && !isNone && !preview.problem && (preview.asking || !preview.data);
  const isReady = mayApply && !past && !bad && !isNone && !isReading && preview.problem === null;
  const isSlow = useSlow(isReading);
  const why = past
    ? t("apply.page.past")
    : (bad?.title ??
      (isNone ? t("apply.page.none") : null) ??
      (preview.problem ? whyNot(preview.problem) : null) ??
      (isReading ? t("apply.page.reading") : undefined));

  const now = reply.of("allow");
  const isOff = now.off || (!isReady && !now.busy);
  const isAsking = discard?.isAsking === true;
  const approve = (button: "allow" | "aside") => {
    const digest = preview.data?.digest;
    if (!isReady || isAsking || digest === undefined) return;
    const approval: Approval = {
      ...{ ...ofRun, digest },
      ...(isPart && { files: paths }),
      ...(button === "aside" && { aside: true }),
    };
    approveBy(reply, button, approval, (approved) => onApplied?.(request, approved));
  };
  const apply = () => approve("allow");
  const asideNow = reply.of("aside");
  useCommand(
    "allow",
    isOpen ? { keys: "Alt A", off: reply.off || !isReady || isAsking, run: apply } : null,
  );

  const recheck = async (method: "coderun.recheck" | "coderun.resume" = "coderun.recheck") => {
    if (await check.send(method, ofRun)) setChecked(checked + 1);
  };
  const { again: goOn = null } = stand ?? {};
  const isAway = !useHostReady();
  // Of a feature some files can be applied and some left out: then the Run alone says it was a part.
  const hasLeft = applied !== null && (run?.applied?.rest?.length ?? 0) > 0;
  return {
    ...{ request, branch, title, project, number, groups, chosen, files, earlier, rows },
    ...{ applied, isOpen, isPart: isPart || hasLeft, isNone, isAway, shared },
    sums: sumOf(chosen.files),
    ...{ stand, moved, discard: isAway ? discard && { ...discard, off: true } : discard },
    /** Of a rest: the files of the same work that were applied before. */
    before: ownRest?.applied ?? null,
    /** What stands in the place of the request: the focus goes on when that changes. */
    is: applied ? "applied" : isOpen ? "open" : (stand?.is ?? "gone"),
    /** What this approval left out, and the way to it while it waits. */
    rest: rest && {
      text: restText(rest),
      see: rest.state === "waits" ? () => show(rest.run.id) : null,
    },
    /** The Run that has the lines of the files. */
    source: run?.id === detail.run && source ? source.run : detail.run,
    /** When the Run began. Null until the host told of it. */
    began: run?.createdAt ?? null,
    checks,
    /** Whether each group is applied, or is to be. */
    isOn: (group: string) => !isGone && chosen.groups.some((one) => one.id === group),
    /** A choice is no answer: it can be made as soon as the request is seen, until the answer is out. */
    canChoose: mayApply && !past && !isAway && !now.busy,
    choose: (group: string, on: boolean) => setChoice({ ...choice, [group]: on }),
    chooseAll: () => setChoice(Object.fromEntries(groups.map((group) => [group.id, true]))),
    /** What is left out waits as a request of its own. */
    left:
      isOpen && isPart && !isNone
        ? t("apply.page.left", {
            count: files.length - paths.length,
            files: namesOf(files.filter(({ path }) => !taken.has(path))),
          })
        : null,
    answer: { busy: now.busy, off: isOff, why: now.why ?? why, press: apply },
    /** The same approval again, after one that a folder in the way has kept from being applied. */
    aside:
      isOpen && isInPlace
        ? {
            busy: asideNow.busy,
            off: asideNow.off || (!isReady && !asideNow.busy),
            why: asideNow.why ?? why,
            press: () => approve("aside"),
          }
        : null,
    /** What stands beside the button: a reason that is seen nowhere else. */
    note: !isOpen ? null : past || isNone ? (why ?? null) : isSlow ? t("apply.page.reading") : null,
    refused: reply.refused ?? check.refused ?? (preview.problem && whyNot(preview.problem)),
    again: goOn
      ? { busy: check.busy, off: check.off || past, press: () => void recheck(goOn) }
      : isOpen && (blocked !== null || own.length > 0 || preview.problem !== null)
        ? {
            busy: check.busy || preview.asking,
            off: check.off || past,
            press: () => (blocked ? void recheck() : preview.again()),
          }
        : null,
    later:
      isOpen && can.includes("later")
        ? {
            off: reply.off,
            why: now.why,
            press: () => {
              const view = useView.getState();
              view.type(fieldOf("later", id), "yes");
              view.openRequest(null);
              tell(t(later));
              leave();
            },
          }
        : null,
  };
}
export type Applying = ReturnType<typeof useApplying>;

/** The rows on the checks are those of the card, in the words of the reference where all is well. */
function rowsOf(
  { detail, at }: ApplyRequest,
  run: CodeRun | null,
  branch: string | null,
  own: readonly string[],
  since: number | null,
): Row[] {
  const { checks } = detail;
  const preview = { files: [], digest: "", changed: [...own] };
  const all = checksOf(detail, branch, preview);
  const is = (id: string) => all.find((row) => row.id === id);
  const time = clockTime(run?.verification?.at ?? at);
  const count = checks?.code === "ask.checks.tests" ? Number(checks.args.count) : null;
  const rows: Row[] = [];
  if (!checks) rows.push({ id: "checks", ok: null, title: t("apply.checks.none") });
  else if (!is("checks")?.ok) rows.push({ id: "checks", ok: false, title: tc(checks) });
  else
    rows.push({
      ...{ id: "checks", ok: true, note: time },
      title: count === null ? tc(checks) : t("apply.page.tests", { count }),
    });
  const same =
    since === null
      ? branch === null
        ? t("ask.apply.sameProject")
        : t("ask.apply.same", { branch })
      : branch === null
        ? t("apply.page.since.project", { time: clockTime(since) })
        : t("apply.page.since", { branch, time: clockTime(since) });
  const isFree = is("shared")?.ok === true;
  const isSame = is("folder")?.ok === true && own.length === 0;
  if (isFree)
    rows.push({
      id: "shared",
      ok: true,
      title: t("apply.page.free"),
      ...(isSame && { note: same }),
    });
  else {
    if (detail.shared && detail.shared.length > 0)
      rows.push({ id: "shared", ok: null, title: named("shared", detail.shared) });
    if (isSame) rows.push({ id: "folder", ok: true, title: same });
  }
  if (detail.blocked) rows.push({ id: "folder", ok: false, title: tc(detail.blocked) });
  if (own.length > 0) rows.push({ id: "own", ok: false, title: named("own", own) });
  return rows;
}

function named(what: "shared" | "own", paths: readonly string[]): string {
  const [path = "", ...more] = paths;
  return more.length > 0
    ? t(`ask.apply.${what}.more`, { path, count: more.length })
    : t(`ask.apply.${what}.one`, { path });
}
