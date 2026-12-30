// What happened in the story until a moment, in the shape of `app.events`: the stretches of work of the
// engine, what was saved in them, what the agents said and decided, and what became of the plan.
//
// A real read or edit takes no time. In the story one is a stretch of minutes, so an edit goes here
// from the save before it to its own: the clips are then as long as the reference draws them.
import type { AppEvent, ChangedPath } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { PlanChange, PlanOp } from "../../../shared/plan.ts";
import { TOOL } from "../drafts.ts";
import {
  changed,
  demo,
  time,
  type DemoClip,
  type DemoEdit,
  type DemoStep,
  type Moment,
} from "./engine.ts";

const { sc, repo } = demo;
/** Shorter than anything of the story: what was a moment before. */
const EPS = 1e-4;

export const coded = (code: string, args: Coded["args"], text: string): Coded => ({
  ...{ code, args, text },
});
const line = (text: string) => coded("event.line", { text }, text);
const TESTS = line("npm test");

/** The name of a conversation of the story everywhere: `codex/t2`. */
export const callOf = (conv: string): string => `${TOOL[sc.CONV[conv]!.ag]}/${conv}`;
const featureOf = (id: string) => sc.FEATS.find((feature) => feature.id === id)!.name;
/** The work of the two conversations that have a copy each. */
export const RUN = "run-csv";
/** The feature the two of them worked on, which is the title of that work. */
export const RUN_TITLE = featureOf(sc.CONV.t3!.f);
/** The plan is one of the project, by its version. */
export const PLAN = "p-04";

/** One file as an event left it. */
export interface Written extends ChangedPath {
  /** `work` is the folder of the project, everything else a copy. */
  tree: string;
  /** Null where there was no file. */
  before: string[] | null;
  after: string[];
}

export interface Happened {
  event: AppEvent;
  /** The track it belongs to, as `ChangeSet.task` names it. */
  track: string | null;
  /** When what it wrote was saved, a minute of the story. */
  saved: number;
  wrote: Written[];
}

type Row = Pick<Happened, "wrote"> & {
  /** Minutes of the story. */
  from: number;
  to: number | null;
  event: Pick<AppEvent, "kind" | "text"> & Partial<AppEvent>;
};

/** What was asked for, in the words of the host: a command, or whose version counts. */
const askedFor: Record<string, () => Partial<AppEvent> & Pick<AppEvent, "text">> = {
  dep: () => ({ text: line(sc.REQ.dep.cmd) }),
  danger: () => ({ text: line(sc.REQ.danger.cmd) }),
  // LEMON itself waits for this one, with the work of both.
  date: () => ({
    ...{ call: null, actor: "other" },
    text: coded("event.wait.conflict", { title: RUN_TITLE }, `Choose a version: ${RUN_TITLE}`),
  }),
};

/** The events of the project on screen until `heard`, the oldest first. */
export function eventsOf(moment: Moment): Happened[] {
  if (moment.before) return [];
  const { line: story, heard } = moment;
  const rows: Row[] = [];
  const by = (conv: string) => ({ call: callOf(conv), actor: TOOL[sc.CONV[conv]!.ag] });
  const put = (from: number, to: number | null, event: Row["event"], wrote: Written[] = []) =>
    rows.push({ from, to, event, wrote });

  // ---- before the plan ----------------------------------------------------------------------

  for (const { t, ag, at, files } of sc.EARLIER) {
    const minute = at - sc.T0;
    const who = ag === "me" ? { call: null, actor: "person" as const } : by("t1");
    if (ag !== "me") put(minute, minute, { kind: "prompt", text: line(t), ...who });
    const wrote = files.map((path) =>
      written(path, "work", repo.old[path] ?? null, repo.base[path] ?? []),
    );
    put(minute, minute, { kind: "edit", ...who, ...named(wrote) }, wrote);
  }
  put(-0.6, -0.6, { kind: "prompt", text: line(sc.FIRST.user), ...by("t1") });
  put(-0.3, -0.3, { kind: "message", text: line(sc.FIRST.reply), ...by("t1") });

  // ---- the work on the steps ----------------------------------------------------------------

  const told = story.events().filter(({ t }) => t <= heard + EPS);
  for (const clip of story.clips(heard)) {
    const { s, e, k, id, conv } = clip;
    const to = clip.open ? null : e;
    const ok = clip.open ? null : true;
    const of = { ...by(conv), step: id };
    if (k === "read") put(s, to, { kind: "read", ...of, ok, ...files([clip.o.file!]) });
    // What the agent thinks over nobody tells but that it does.
    if (k === "plan")
      put(s, to, { kind: "plan", ...of, text: coded("event.plan.began", {}, "Started planning") });
    if (k === "bench") put(s, to, { kind: "run", ...of, ok, text: line("npm run bench") });
    if (k === "wait") put(s, to, { kind: "wait", ...of, ok, ...askedFor[clip.o.id!]!() });
    if (k === "edit")
      editsIn(moment, clip).forEach(({ event, ...row }) => {
        rows.push({ ...row, event: { ...of, ...event } });
      });
    if (k === "test" || k === "fail") {
      const end = told.find((one) => one.id === id && one.k === k && one.t > s && one.t <= e + EPS);
      const tests = end ? { passed: end.pass!, total: end.total! } : null;
      // A check is over when its result is told. What the agent does about a failure comes after it.
      const over = end ? end.t : null;
      put(s, over, { kind: "check", ...of, ok: end ? k === "test" : null, tests, text: TESTS });
    }
  }

  // ---- what was said, and what became of the plan -------------------------------------------

  const title = { title: sc.project.v };
  for (const { t, k, id, conv, text, pass, total } of told) {
    const of = { ...by(conv), step: id };
    if (k === "say") put(t, t, { kind: "message", ...of, text: line(text!) });
    if (k === "decide")
      put(t, t, {
        kind: "decision",
        ...of,
        text: coded("event.decision.made", { value: text! }, text!),
      });
    const answered = (ask: string) =>
      told.find((one) => one.k === "answer" && one.id === ask)?.t ?? null;
    if (k === "plan") {
      const plan = coded("event.plan.set", title, `Plan: ${title.title}`);
      put(t, t, { kind: "plan", ...by(conv), text: plan });
      const to = answered("plan");
      const ask = coded("ask.title.plan", title, `Plan: ${title.title}`);
      put(t, to, { kind: "wait", ...by(conv), text: ask, ok: to === null ? null : true });
    }
    if (k === "ask" && id === "apply") {
      const to = answered("apply");
      const ask = coded("ask.title.apply", title, `Apply: ${title.title}`);
      put(t, to, {
        kind: "wait",
        call: null,
        actor: "other",
        text: ask,
        ok: to === null ? null : true,
      });
    }
    // All checks once more, when the last step is done. They belong to no step.
    if (k === "test" && id === "z") {
      const tests = { passed: pass!, total: total! };
      const { start } = moment.now.M.z;
      put(start, t, { kind: "check", ...by(conv), ok: true, tests, text: TESTS });
    }
    // The host tells of every report. The reference lists none of those that say how far a step is:
    // they stand in `plan.changes` alone.
    const op = OPS[k];
    if (op) {
      const step = moment.now.steps[id]!.t;
      const [code, en] = SAID[op]!;
      // What came or went belongs to the step the conversation worked on.
      const own = op === "start" || op === "done" ? id : stepAt(moment, conv, t - EPS);
      put(t, t, { kind: "plan", ...of, step: own, text: coded(code, { step }, `${en}: ${step}`) });
    }
  }

  // ---- one after the other ------------------------------------------------------------------

  // What became of the plan comes before the work that goes on from there.
  const isWork = ({ event }: Row) => Number(event.kind !== "plan");
  rows.sort((a, b) => a.from - b.from || isWork(a) - isWork(b));
  /** The instruction a conversation is at. */
  const prompts = new Map<string, number>();
  return rows.map(({ from, to, event, wrote }, index): Happened => {
    const id = index + 1;
    const call = event.call ?? null;
    if (event.kind === "prompt") prompts.set(call!, id);
    const prompt = event.kind === "prompt" ? null : (prompts.get(call!) ?? null);
    const step = event.step ?? null;
    return {
      event: {
        ...{ id, at: time(from), until: to === null ? null : time(to), call, subagent: null },
        ...{ actor: "other", ok: null, files: [], created: [], deleted: [], lines: null },
        ...{ tests: null, step, prompt, ...event },
      },
      track: step
        ? `step:${step}`
        : prompt
          ? `prompt:${prompt}`
          : event.actor === "person"
            ? "own"
            : null,
      ...{ saved: to ?? from, wrote },
    };
  });
}

/** The step a conversation works on at a minute, or null. */
const stepAt = ({ line: story }: Moment, conv: string, minute: number) =>
  story.clips(minute).findLast((clip) => clip.conv === conv && clip.open)?.id ?? null;

// ---- files ----------------------------------------------------------------------------------

function written(path: string, tree: string, before: string[] | null, after: string[]): Written {
  const status = before === null ? "added" : "modified";
  return { path, tree, before, after, status, ...changed(before, after) };
}

/** How the host names the files of an event. */
function files(paths: string[]): Pick<AppEvent, "text" | "files"> {
  const [path = "", ...more] = paths;
  const count = more.length;
  const text =
    count === 0
      ? line(path)
      : coded("event.filesMore", { path, count }, `${path} and ${count} more`);
  return { files: paths, text };
}
const named = (wrote: Written[]) => ({
  ...files(wrote.map(({ path }) => path)),
  ok: true,
  created: wrote.flatMap(({ status, path }) => (status === "added" ? [path] : [])),
  lines: {
    added: wrote.reduce((sum, one) => sum + one.added, 0),
    removed: wrote.reduce((sum, one) => sum + one.removed, 0),
  },
});

/** The edits of a stretch, each from the save before it to its own. */
function editsIn({ line: story, edits, heard, now }: Moment, clip: DemoClip): Row[] {
  const main = edits.find(
    ({ id, file, s, e }) =>
      id === clip.id && file === clip.o.file && s < clip.s + EPS && clip.s < e - EPS,
  );
  if (!main) throw new Error(`The demo has no edit of ${clip.o.file} in ${clip.id}`);
  // Some steps save several files at once.
  const together = edits.filter(({ id, s }) => id === main.id && s === main.s);
  const { f } = now.steps[clip.id]!;
  // Two features change one of the files at the same time. Each says its own lines.
  const textAt = ({ file, tree }: DemoEdit, minute: number) =>
    story.only(f, file, minute, tree).lines;
  const rows: Row[] = [];
  let from = clip.s;
  for (const { t } of main.saves) {
    if (t < clip.s + EPS || t > Math.min(clip.e, heard) + EPS) continue;
    const wrote = together.map((edit) =>
      written(edit.file, edit.tree, textAt(edit, t - EPS), textAt(edit, t) ?? []),
    );
    rows.push({ from, to: t, wrote, event: { kind: "edit", ...named(wrote) } });
    from = t;
  }
  // What it writes now is not saved yet, so nobody can say its lines.
  if (clip.open && from < heard - EPS)
    rows.push({ from, to: null, wrote: [], event: { kind: "edit", ...files([main.file]) } });
  return rows;
}

// ---- the plan -------------------------------------------------------------------------------

const OPS: Record<string, PlanOp | undefined> = {
  ...{ start: "start", end: "done", add: "add", gone: "drop" },
};
const SAID: Partial<Record<PlanOp, [code: string, en: string]>> = {
  start: ["event.plan.start", "Started"],
  done: ["event.plan.done", "Done"],
  add: ["event.plan.add", "Added"],
  drop: ["event.plan.drop", "Dropped"],
};

/** How many tasks of a step are done, as the demo counts them. */
export const tasksDone = ({ st, p, d: { check } }: DemoStep): number =>
  st === "done"
    ? check.length
    : ["run", "wait", "stop"].includes(st)
      ? Math.max(0, Math.min(Math.floor(p * check.length), check.length - 1))
      : 0;

/** The percentage as the demo has it: what is done of the sizes, never rounded up. */
export const percent = (steps: { size: number; part: number }[]): number => {
  const all = steps.reduce((sum, { size }) => sum + size, 0);
  const done = steps.reduce((sum, { size, part }) => sum + size * part, 0);
  return all === 0 ? 0 : Math.floor((done / all) * 100 + 1e-9);
};

/** What the agents reported about the plan until `heard`, the oldest first (`plan.changes`). */
export function changesOfPlan({ line: story, heard, before }: Moment): PlanChange[] {
  if (before) return [];
  const told = story.events().filter(({ t }) => t <= heard + EPS);
  type Op = { t: number; op: PlanOp; id: string | null; conv: string };
  const ops: Op[] = told.flatMap(({ t, k, id, conv }): Op[] => {
    const op = k === "plan" ? "set" : OPS[k];
    if (op) return [{ t, op, id: k === "plan" ? null : id, conv }];
    // With a file that is saved, a check that is over and a few words an agent says how far it is.
    const says = ["save", "fail", "test", "bench", "say"].includes(k) && id in sc.STEPS;
    return says ? [{ t, op: "now", id, conv }] : [];
  });

  const counted = (steps: DemoStep[]) =>
    percent(steps.filter(({ st }) => st !== "gone").map(({ size, p }) => ({ size, part: p })));
  let last = 0;
  return ops.map(({ t, op, id, conv }, index): PlanChange => {
    // One report can change several steps. The next of them are as they were before it.
    const now = story.at(t).steps;
    const before = story.at(t - EPS).steps;
    const together = ops.filter((one) => Math.abs(one.t - t) < EPS);
    const next = new Set(together.map((one) => one.id));
    ops.slice(0, index + 1).forEach((one) => next.delete(one.id));
    const steps = Object.keys(now).flatMap((one) => (next.has(one) ? before[one] : now[one]) ?? []);
    const [from, to] = [last, counted(steps)];
    last = to;
    return {
      ...{ id: index + 1, plan: PLAN, at: time(t), conversation: callOf(conv), op, step: id },
      reason: op === "add" || op === "drop" ? (now[id!]?.why ?? null) : null,
      ...{ before: from, after: to },
    };
  });
}
