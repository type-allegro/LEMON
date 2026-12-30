// The host behind a scene of the reference's story. `app.state` and the plan are answered in the page
// (../bridge.ts) from `stateOf`; everything else the window asks comes from here, worked out of the
// same events, so that the plan, the timeline and the changes say the same.
import type {
  AppEvent,
  AppMethods,
  ChangedPath,
  ChangeSet,
  Comparison,
} from "../../../shared/app.ts";
import type {
  ChangeEdit,
  ChangeFile,
  ChangeFileDetail,
  RevertPreview,
  RunFilePart,
} from "../../../shared/changes.ts";
import type { CodeRun, CodeRunAgent, CodeRunFileChange } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import type { Canned } from "../bridge.ts";
import { HOME, TOOL, type Language } from "../drafts.ts";
import { madeHost, type MadeHost } from "../pro/host.ts";
import type { Sample } from "../sample.ts";
import type { Chosen as OnCanvas, Level } from "../../../ui/canvas/state.ts";
import type { Chosen as OnTimeline } from "../../../ui/timeline/state.ts";
import { APPROVALS } from "./approvals.ts";
import { changed, demo, said, time, type Moment } from "./engine.ts";
import {
  changesOfPlan,
  coded,
  eventsOf,
  PLAN,
  RUN,
  RUN_TITLE,
  type Happened,
  type Written,
} from "./events.ts";
import { gitOf } from "./git.ts";
import { dateOf, RUN_ALL, stateOf, workspaceOf } from "./state.ts";

const { sc, repo } = demo;
const HERE = workspaceOf(sc.project.id);
const WORK = "work";

/**
 * What the story does not have: the graph of the code, rules, decisions with their history, and
 * usage. These answers are those of the approved drafts (../pro/host.ts) and tell nothing of the
 * reference.
 */
const NOT_OF_THE_STORY = new Set([
  ...["flow.find", "flow.graph", "flow.impact", "flow.status", "flow.uses"],
  ...["approval.rules", "journal.decisions", "usage.show"],
]);

type Params = Record<string, unknown>;
/** A scope of changes, as far as the window asks for one. */
interface Scope {
  task?: string;
  run?: string;
  paths?: string[];
  since?: number;
  until?: number;
}
/** One file as one event wrote it. */
interface Write extends Written {
  of: Happened;
  at: number;
}

/** What the person chose on each screen at a scene: the tab, the view, the level. */
export interface Shown {
  canvas: Partial<OnCanvas>;
  timeline: Partial<OnTimeline>;
}

export interface Story {
  moment: Moment;
  sample: Sample;
  host: MadeHost;
  shown: Shown;
}

/** The window at a scene: `lite-now`, `pro-change`. */
export function storyOf(name: string, language: Language): Story {
  const { moment, sample } = stateOf(name, language);
  const host = hostOf(moment, language);
  // What the host says crosses to the window as a copy. The lists of the demo are also of another
  // context, where an `Array` is not the one of this program.
  return {
    ...{ moment, sample: structuredClone(sample), shown: shownOf(moment, sample, host) },
    host: { ...host, answer: (...asked) => structuredClone(host.answer(...asked)) },
  };
}

/** The choices of the demo at a scene (`L`, `P` of store.js), as the states of the two screens. */
function shownOf({ chosen, project }: Moment, sample: Sample, host: MadeHost): Shown {
  const { page, at, lite, pro } = chosen;
  const here = workspaceOf(project);
  const waiting = sample.state.requests.filter(
    (one) => one.project === here && one.state === "open",
  );
  const asked = (kind: string) => waiting.find((one) => one.kind === kind)?.id ?? null;
  // A view of the demo that is about a request names none: it is the one of its kind.
  const about = { two: asked("conflict"), apply: asked("apply"), ask: asked("tool") };
  const of = (view: string | undefined) => about[view as keyof typeof about] ?? null;
  const canvas: Partial<OnCanvas> = {
    ...(lite.zoom !== undefined && { zoom: lite.zoom as Level }),
    ...(lite.focus !== undefined && { focus: lite.focus }),
    ...((page === "two" || page === "apply") &&
      of(page) && { page: { kind: page, request: of(page)! } }),
  };

  const view = pro.page ?? page ?? undefined;
  const told = host.answer("app.changes", { project: here });
  const sets = told && "result" in told ? (told.result as { sets: ChangeSet[] }).sets : [];
  // The demo opens the change of a feature; here a change is that of a step.
  const stepOf = ({ task }: ChangeSet) =>
    sc.STEPS[task.replace(/^step:/, "")] as { f?: string } | undefined;
  const set = sets.find((one) => pro.chg !== undefined && stepOf(one)?.f === pro.chg);
  const timeline: Partial<OnTimeline> = {
    ...(pro.tab !== undefined && { tab: pro.tab as OnTimeline["tab"] }),
    ...(view !== undefined && { page: view as OnTimeline["page"], request: of(view) }),
    ...(pro.big && { wide: true }),
    ...(pro.sel !== undefined && { step: pro.sel }),
    ...(set && { change: set.task }),
    ...(pro.file !== undefined && { file: pro.file }),
    ...(at !== null && { at: time(at) }),
    ...(pro.a !== undefined && { from: time(pro.a) }),
  };
  return { canvas, timeline };
}

function hostOf(moment: Moment, language: Language): MadeHost {
  const { now, heard } = moment;
  const day = eventsOf(moment);
  const known = new Map(day.map(({ event }) => [event.id, event]));
  const stored = new Map<number, number>();
  const other = madeHost(
    { project: workspaceOf(moment.project), minute: sc.T0 + heard, view: "ask" },
    language,
  );

  // ---- the events ---------------------------------------------------------------------------

  const events = ({ project, before, after, until, limit = 1000, kinds }: Params) => {
    const most = Number(limit);
    // Of the other projects the story knows the plan and who worked when, and no event.
    const all = [...(project === HERE ? known.values() : [])]
      .filter(({ kind }) => !Array.isArray(kinds) || kinds.includes(kind))
      .filter(({ at }) => typeof until !== "number" || at <= until)
      .sort((a, b) => a.at - b.at || a.id - b.id);
    if (typeof after === "number") {
      const news = all.filter(({ id }) => (stored.get(id) ?? 1) > after);
      return { seq: 1, events: news.slice(0, most), more: news.length > most };
    }
    const end = typeof before === "number" ? all.findIndex(({ id }) => id === before) : all.length;
    const older = all.slice(0, Math.max(0, end));
    return { seq: 1, events: older.slice(-most), more: older.length > most };
  };

  // ---- changes ------------------------------------------------------------------------------

  const writes: Write[] = day.flatMap((of) =>
    of.wrote.map((one) => ({ ...one, of, at: time(of.saved) })),
  );
  const inFolder = writes.filter(({ tree }) => tree === WORK);
  const within = ({ since = 0, until = time(heard) }: Scope) =>
    inFolder.filter(({ at }) => at >= since && at <= until);

  /** Files changed by several writes, each once. What two tasks changed in one stays apart. */
  function summed(all: readonly Write[]): ChangedPath[] {
    const files = new Map<string, ChangedPath>();
    for (const { path, status, added, removed } of all) {
      const sum = files.get(path);
      files.set(path, {
        ...{ path, status: sum?.status ?? status },
        added: added + (sum?.added ?? 0),
        removed: removed + (sum?.removed ?? 0),
      });
    }
    return [...files.values()];
  }

  const changes = ({ project, since, until }: Params): AppMethods["app.changes"]["result"] => {
    if (project !== HERE || moment.before) return { sets: [], files: [] };
    const end = typeof until === "number" ? until : time(heard);
    const from = typeof since === "number" ? since : 0;
    const all = within({ since: from, until: end });
    const tracks = new Set(all.map(({ of }) => of.track!));
    const sets = [...tracks].map((task): ChangeSet => {
      const own = all.filter(({ of }) => of.track === task);
      const agents = new Set(own.map(({ of }) => of.event.actor).filter(isTool));
      return {
        // What comes from the copies is the result of their Run, as the host applies it.
        run: task === `step:${joined.id}` ? RUN : null,
        ...{ task, at: Math.max(...own.map(({ at }) => at)), agents: [...agents] },
        ...{ files: summed(own), reverted: false },
      };
    });
    // What was there before the plan is committed: the rest is what the plan changed.
    const minute = Math.min(heard, (end - time(0)) / 60_000);
    const files = moment.line
      .files(minute)
      .filter(({ tree }) => tree === WORK)
      .map(({ file, add, del, isNew }): ChangedPath => ({
        ...{ path: file, status: isNew ? "added" : "modified", added: add, removed: del },
      }));
    return {
      sets: sets.sort((a, b) => b.at - a.at),
      files: files.sort((a, b) => (a.path < b.path ? -1 : 1)),
    };
  };

  /** The newest check of the folder that is over: not one an agent ran in its copy. */
  const checked = (() => {
    const copies = new Set(Object.keys(sc.STEPS).filter((id) => sc.STEPS[id]!.tree));
    return day.findLast(
      ({ event }) => event.kind === "check" && event.tests && !copies.has(event.step ?? ""),
    )?.event;
  })();
  const exact = { level: "exact" as const, percent: null, reason: coded("", {}, "") };

  function fileOf(sum: ChangedPath, edits: Write[]): ChangeFile {
    const newest = Math.max(...edits.map(({ at }) => at));
    const state = !checked ? "none" : newest > checked.until! ? "stale" : "passed";
    const texts = { none: "Not checked", stale: "Not checked since edit", passed: "Passed" };
    const text = coded(`flow.change.verification.${state}`, {}, texts[state]);
    return {
      ...sum,
      ...{ tree: "", base: null, head: null, edits: edits.toReversed().map(editOf) },
      verification: { then: state, now: state, text },
      ...{ confidence: exact, revertable: true },
    };
  }

  function editOf({ of: { event }, at, added, removed }: Write): ChangeEdit {
    const step = event.step === null ? null : now.steps[event.step]!;
    const prompt = event.prompt === null ? null : known.get(event.prompt)!;
    return {
      ...{ event: event.id, at, actor: event.actor, tool: event.actor, session: 1 },
      ...{ episode: event.prompt, number: event.prompt },
      step: step && { id: event.id, kind: "progress", text: step.t, provenance: "claim" },
      ...{ instruction: prompt?.text.text ?? null, asked: prompt?.at ?? null, via: null },
      ...{ confidence: exact, added, removed, version: event.id, revertable: true },
    };
  }

  /** The writes of a scope, or null for one the window does not ask for here. */
  function writesOf(scope: Scope): Write[] | null {
    if (scope.run === RUN_ALL) return inFolder.filter(({ at }) => at >= time(0));
    if (scope.run !== undefined) return null;
    if (!scope.task && !scope.paths && scope.since === undefined) return null;
    return within(scope)
      .filter(({ of }) => scope.task === undefined || of.track === scope.task)
      .filter(({ path }) => !scope.paths || scope.paths.includes(path));
  }

  function changedFiles(scope: Scope): ChangeFile[] {
    if (scope.run === RUN) return copiedFiles();
    const all = writesOf(scope) ?? [];
    return summed(all).map((sum) =>
      fileOf(
        sum,
        all.filter(({ path }) => path === sum.path),
      ),
    );
  }

  const textOf = (lines: string[] | null | undefined) => (lines ? `${lines.join("\n")}\n` : null);

  function changedFile(scope: Scope, path: string): ChangeFileDetail | null {
    const file = changedFiles(scope).find((one) => one.path === path);
    if (!file) return null;
    if (file.run) {
      const parts = file.run.parts.map((part) => ({
        ...part,
        headText: textOf(copyOf(part.agent).textOf(path)),
      }));
      const taken = parts.find(({ agent }) => agent === file.run!.by) ?? parts[0]!;
      const baseText = textOf(repo.base[path]);
      return {
        ...file,
        run: { ...file.run, parts },
        baseText,
        headText: taken.headText,
        checks: [],
      };
    }
    const own = writesOf(scope)!.filter((one) => one.path === path);
    const [first, last] = [own[0]!, own.at(-1)!];
    // Where several tasks changed the file, it is what all of them made of it.
    const isShared = own.some(({ of }) => of.track !== first.of.track);
    const texts = isShared
      ? [first.before, moment.line.file(path, last.of.saved, WORK).lines]
      : [first.before, last.after];
    const passed = file.verification.now === "passed" ? checked!.tests : null;
    return {
      ...file,
      ...{ baseText: textOf(texts[0]), headText: textOf(texts[1]) },
      checks: passed ? [{ command: "npm test", ...passed }] : [],
    };
  }

  const undone = (target: RevertPreview["target"]): RevertPreview => {
    const scope = { ...("scope" in target ? (target.scope as Scope) : {}) };
    if ("run" in target && target.run !== undefined) scope.run = target.run;
    const only = "paths" in target ? target.paths : "path" in target ? [target.path] : null;
    const files = changedFiles(scope).filter(({ path }) => !only || only.includes(path));
    const step = files[0]?.edits[0]?.step;
    return {
      ...{ id: "undo-1", digest: "d-1", target, title: coded("", {}, step?.text ?? "") },
      ...{ ok: true, refusal: null, pause: null, also: [], ways: [] },
      files: files.map(({ path, status }) => {
        const { baseText, headText } = changedFile(scope, path)!;
        return {
          ...{ path, tree: "", action: status === "added" ? "delete" : "restore" },
          ...{ why: coded("", {}, ""), conflict: null, result: { text: baseText } },
          current: { sha256: "1".repeat(64), text: headText },
        };
      }),
    };
  };

  // ---- work in copies -----------------------------------------------------------------------

  /** The two conversations that worked on the same thing, each in a copy. */
  const copies = sc.REQ.date.opts.map(({ v }, index) => {
    const [step] = Object.values(now.steps).filter(
      ({ id, ag }) => sc.STEPS[id]!.tree && ag[0] === v,
    );
    const { conv, tree } = sc.STEPS[step!.id]!;
    return {
      ...{ letter: "ab"[index]!, tool: TOOL[v] as CodeRunAgent["tool"], step: step!, conv },
      textOf: (path: string) => moment.line.file(path, heard, tree!).lines,
      files: summed(writes.filter((one) => one.tree === tree)).map(({ path, status }) => ({
        ...{ path, status: status as "added" | "modified" },
        ...changed(repo.base[path] ?? null, moment.line.file(path, heard, tree!).lines),
      })),
    };
  });
  const copyOf = (letter: string) => copies.find((copy) => copy.letter === letter)!;
  /** The step that waits for the choice, and the one that puts the result into the folder. */
  const choice = Object.values(now.steps).find((step) => step.after.includes(copies[0]!.step.id))!;
  const joined = Object.values(now.steps).find((step) => step.after.includes(choice.id))!;
  const isChosen = choice.st === "done";
  const isJoined = joined.st === "done";

  const copiedFiles = (): ChangeFile[] => {
    const paths = new Set(copies.flatMap(({ files }) => files.map(({ path }) => path)));
    return [...paths].map((path) => {
      const parts = copies.flatMap(({ letter, tool, files }, index): RunFilePart[] => {
        const file = files.find((one) => one.path === path);
        const taken = !isChosen ? "pending" : index === 0 ? "whole" : "none";
        return file ? [{ agent: letter, tool, ...file, taken }] : [];
      });
      const { status, added, removed, agent } = parts[0]!;
      const edits = writes.filter((one) => one.path === path && one.tree !== WORK);
      return {
        ...fileOf({ path, status, added, removed }, edits),
        run: { merged: isChosen, by: isChosen ? agent : null, parts },
      };
    });
  };

  /** What the applied result of the copies is made of: the version that was chosen. */
  const result = (): CodeRunFileChange[] => copies[0]!.files;
  const runOf = (
    id: string,
    number: number,
    title: string,
    change: Partial<CodeRun> & Pick<CodeRun, "createdAt" | "agents">,
  ): CodeRun => ({
    ...{ id, number, workspace: HERE, title, task: sc.FIRST.user },
    base: { head: "4c19e0b", commit: "4c19e0b", dirty: false, digest: "d-0", branch: "main" },
    ...{ verify: "npm test", state: "running", stage: "work", block: null, hold: false },
    ...{ interrupted: false, verification: null, disposition: null, applied: null },
    merge: {
      ...{ state: "pending", commit: null, files: 0, merged: [], error: null, changes: [] },
      conflicts: [],
    },
    ...{ successor: null, notice: null, confirmedAt: null, stale: false, stalePaths: [] },
    ...{ updatedAt: time(heard), seq: 1, lastEvent: 1 },
    ...change,
  });
  const verified = (at: number, testsPassed: number): CodeRun["verification"] => ({
    ...{ passed: true, command: "npm test", exitCode: 0, output: "", at },
    ...{ testsPassed, testsFailed: 0 },
  });
  const agentOf = (copy: (typeof copies)[number]): CodeRunAgent => {
    const { letter, tool, step, conv, files } = copy;
    const isDone = step.st === "done";
    const sum = (of: "added" | "removed") => files.reduce((all, file) => all + file[of], 0);
    return {
      ...{ id: letter, letter, tool, model: null, extra: null, branch: `lemonade/${conv}` },
      worktree: `${HOME}/.local/share/lemonade/copies/${conv}`,
      ...{ state: isDone ? "done" : "running", attempt: 1, attempts: 3 },
      ...{ session: Object.keys(sc.CONV).indexOf(conv) + 1, failure: null, verify: null },
      result: isDone
        ? {
            ...{ commit: `7d02f4${letter}`, files: files.length, changes: files },
            ...{ added: sum("added"), removed: sum("removed") },
          }
        : null,
    };
  };

  function runs(): CodeRun[] {
    const all: CodeRun[] = [];
    const [first] = copies;
    if (moment.before || first!.step.st === "todo") return all;
    const waits = choice.st === "wait";
    const { conflicts, ...merge } = {
      state: isChosen ? "merged" : waits ? "conflict" : "pending",
      ...{ commit: isChosen ? "7d02f4c" : null, files: isChosen ? result().length : 0 },
      ...{ merged: isChosen ? ["a"] : [], error: null, changes: isChosen ? result() : [] },
      conflicts: waits || isChosen ? [conflict()] : [],
    } satisfies CodeRun["merge"];
    const files = result().map(({ path }) => path);
    all.push(
      runOf(RUN, 1, RUN_TITLE, {
        ...{ createdAt: time(first!.step.start!), agents: copies.map(agentOf) },
        state: isJoined ? "approved" : waits ? "blocked" : "running",
        stage: isJoined ? "apply" : isChosen ? "verify" : waits ? "merge" : "work",
        ...{ block: waits ? "mergeConflict" : null, merge: { ...merge, conflicts } },
        verification: isJoined ? verified(time(joined.end!), 53) : null,
        applied: isJoined ? { files, at: time(joined.end!), change: "apply-1", episode: 1 } : null,
      }),
    );
    if (now.z.st === "wait" || now.z.st === "done") {
      const whole = changes({ project: HERE, since: time(0) }).files.map(({ path, ...file }) => ({
        ...{ path, ...file, status: file.status as "added" | "modified" },
      }));
      const isApplied = now.z.st === "done";
      const paths = whole.map(({ path }) => path);
      all.unshift(
        runOf(RUN_ALL, 2, sc.project.v, {
          ...{ createdAt: time(now.M.z.start), agents: [] },
          ...{ state: isApplied ? "approved" : "verified", stage: isApplied ? "apply" : "approve" },
          merge: {
            ...{ state: "merged", commit: "7d02f4d", files: whole.length, merged: [] },
            ...{ error: null, changes: whole, conflicts: [] },
          },
          verification: verified(time(now.M.z.tested), now.tests.total),
          applied: isApplied
            ? { files: paths, at: time(now.z.at), change: "apply-2", episode: 1 }
            : null,
        }),
      );
    }
    return all;
  }

  /** The function both of them wrote, with its lines in a version of the file. */
  const SYMBOL = "parseDate";
  function placeOf(lines: string[]) {
    const start = lines.findIndex((text) => text.includes(`function ${SYMBOL}(`));
    return { start: start + 1, lines: lines.slice(start, lines.indexOf("}", start) + 1) };
  }
  const versions = () => copies.map(({ textOf }) => placeOf(textOf(sc.F.csv)!));
  function conflict(): CodeRun["merge"]["conflicts"][number] {
    const { start, lines } = placeOf(repo.base[sc.F.csv]!);
    return {
      ...{ path: sc.F.csv, lines: [start, start + lines.length - 1], agents: ["a", "b"] },
      ...{
        choice: isChosen ? { agent: "a" } : null,
        resolved: isChosen,
        by: isChosen ? "a" : null,
      },
      sides: versions().map((side, index) => ({ agent: "ab"[index]!, lines: side.lines })),
    };
  }

  const compared = (): Comparison => ({
    ...{ run: RUN, path: sc.F.csv, symbol: `${SYMBOL}()` },
    files: [{ path: sc.F.csv, taken: isChosen ? "a" : null }],
    base: { places: [placeOf(repo.base[sc.F.csv]!)], checks: null },
    sides: copies.map(({ letter, tool, step }, index) => ({
      ...{ agent: letter, tools: [tool], places: [versions()[index]!] },
      says: said(sc.REQ.date.opts[index]!.s, language),
      checks: { passed: 53, total: 53 },
      assumed: (sc.STEPS[step.id]!.decide ?? []).map(([, text]) => text),
      ...{ attempts: 1, took: (step.end! - step.start!) * 60_000 },
    })),
    // What the lines of the base gave the story does not say.
    examples: sc.REQ.date.rows.map(([input, ...gave]) => ({
      ...{ input, base: null },
      sides: gave.map((answer) => ({ text: dateOf(input, answer), ok: true })),
    })),
  });

  // ---- all together -------------------------------------------------------------------------

  const git = gitOf((path) => !(path in repo.base));
  const previewed = (run: unknown): CodeRunFileChange[] =>
    runs().find(({ id }) => id === run)?.merge.changes ?? [];
  const answers: Record<string, (params: Params) => unknown> = {
    "app.events": events,
    "app.changes": changes,
    "app.words": ({ events: ids }) => ({
      words: (Array.isArray(ids) ? (ids as number[]) : []).flatMap((id) => {
        const event = known.get(id);
        const isSaid = event?.kind === "prompt" || event?.kind === "message";
        return isSaid ? [{ event: id, text: event.text.text }] : [];
      }),
    }),
    "app.compare": compared,
    // What rules and the person answered, up to the last thing the window heard.
    "approval.list": ({ workspace }) => ({
      approvals: APPROVALS.filter(
        (one) =>
          (workspace === undefined || one.workspace === workspace) && one.requested <= time(heard),
      ),
    }),
    "changes.list": ({ scope }) => {
      const files = changedFiles(scope as Scope);
      const sum = (of: "added" | "removed") => files.reduce((all, file) => all + file[of], 0);
      const totals = { files: files.length, added: sum("added"), removed: sum("removed") };
      return { files, groups: [], totals };
    },
    "changes.file": ({ scope, path }) => changedFile(scope as Scope, String(path)),
    "check.command": () => ({ command: "npm test", whole: true }),
    // The one check that failed ran in a copy.
    "check.failed": () => null,
    "coderun.list": ({ workspace }) => ({ runs: workspace === HERE ? runs() : [] }),
    "coderun.preview": ({ run }) => ({ files: previewed(run), digest: "d-1" }),
    "coderun.ready": () => ({ ready: true }),
    "coderun.show": ({ run }) => runs().find(({ id }) => id === run) ?? null,
    "journal.file": ({ path, tree }) => {
      // As the last edit there left it, or as the repository has it.
      const lines = inFolder.findLast((one) => one.path === path)?.after ?? repo.base[String(path)];
      const text = tree === undefined ? textOf(lines) : null;
      return text === null ? null : { path, tree: "work", text, hash: null };
    },
    // What an edit left of the file it wrote.
    "journal.version": ({ id }) => {
      const text = textOf(writes.findLast(({ of }) => of.event.id === id)?.after);
      return text === null ? null : { version: id, text, previous: null };
    },
    "plan.changes": ({ plan, limit = 200 }) => ({
      // The newest first.
      changes: plan === PLAN ? changesOfPlan(moment).toReversed().slice(0, Number(limit)) : [],
    }),
    "revert.preview": ({ target }) => undone(target as RevertPreview["target"]),
    ...git.answers,
  };

  return {
    answer(method, params): Canned | null {
      if (NOT_OF_THE_STORY.has(method)) return other.answer(method, params);
      const answer = answers[method];
      if (!answer) return null;
      const result = answer(params);
      return result === null && method !== "check.failed"
        ? { error: { message: "There is no such thing." } }
        : { result };
    },
    add(more: readonly AppEvent[], seq) {
      for (const event of more) {
        known.set(event.id, event);
        stored.set(event.id, seq);
        if (event.kind === "edit") git.wrote(event.files);
      }
    },
  };
}

const isTool = (actor: string): actor is Tool => Object.values(TOOL).includes(actor as Tool);
