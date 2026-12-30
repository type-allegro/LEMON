// The state of the window at a scene of the reference as the host tells it (`app.state` and the plan):
// the projects, their conversations, what waits for an answer and how far each step is.
//
// Every number is the one the reference shows. Where the host says a thing by a rule of its own, such
// as the title of a request, that rule counts. What an agent wrote stays in the language of its
// conversation, in both languages of the window.
import type { AppRequest, Call, Project, ToolDetail } from "../../../shared/app.ts";
import type { Plan, PlanStep, Reason } from "../../../shared/plan.ts";
import type { RiskSignal } from "../../../shared/session.ts";
import { HOME, TOOL, type Language, type Who } from "../drafts.ts";
import { withReach } from "../../../ui/state/testing.ts";
import { addressOf, sampleOf, type Sample } from "../sample.ts";
import {
  demo,
  momentOf,
  said,
  time,
  type DemoStep,
  type FarProject,
  type Moment,
} from "./engine.ts";
import {
  callOf,
  changesOfPlan,
  coded,
  eventsOf,
  percent,
  PLAN,
  RUN,
  RUN_TITLE,
  tasksDone,
} from "./events.ts";

const { sc } = demo;
/** The Run whose result is the whole plan: the reference asks once to apply all of it. */
export const RUN_ALL = "run-all";

/** Every number the demo leaves open is `Infinity` or not there. */
const known = (minute: number | null | undefined): minute is number =>
  typeof minute === "number" && Number.isFinite(minute);
const timeOf = (minute: number | null | undefined) => (known(minute) ? time(minute) : null);

export const workspaceOf = (project: string): string => `w-${project}`;
const HERE = workspaceOf(sc.project.id);

// ---- the plan -------------------------------------------------------------------------------

/** The conversations that work on a step: that of each of its agents within its feature. */
const ownersOf = ({ ag, f }: DemoStep) =>
  ag.flatMap((who) =>
    Object.keys(sc.CONV).filter((id) => sc.CONV[id]!.ag === who && sc.CONV[id]!.f === f),
  );

export function planOf(moment: Moment): Plan | null {
  const { now, heard, before } = moment;
  if (before) return null;
  const { steps, plan } = now;
  /** Who waited for a step that was dropped waits for what came before it. */
  const waitsFor = (id: string): string[] => {
    const step = steps[id];
    return !step ? [] : step.st === "gone" ? step.after.flatMap(waitsFor) : [id];
  };
  const all = Object.values(steps).map((step, order): PlanStep => {
    const { st, p } = step;
    const conversation = callOf(step.conv);
    const isGone = st === "gone";
    const [started, ended] = [timeOf(step.start), timeOf(step.end)];
    const reason = (kind: Reason["kind"], minute: number): Reason => ({
      ...{ kind, text: step.why ?? "", at: time(minute), conversation },
    });
    return {
      ...{ id: step.id, feature: step.f, name: step.t, size: step.size, minutes: step.est },
      after: (isGone ? step.after : step.after.flatMap(waitsFor)).filter((id) => id in steps),
      state: isGone ? "dropped" : st === "done" || st === "todo" ? st : "doing",
      now: isGone || st === "done" ? null : (step.sub ?? null),
      share: st === "todo" || st === "done" || isGone ? null : p,
      part: isGone ? 0 : p,
      tasks: step.d.check.map((name, index) => ({ name, done: index < tasksDone(step) })),
      owners: started === null ? [] : ownersOf(step).map(callOf),
      ...{ started, ended, order },
      by: {
        ...{ kind: "claim", conversation },
        at: timeOf(step.goneAt) ?? ended ?? started ?? timeOf(step.added) ?? time(0),
      },
      reason: isGone
        ? reason("dropped", step.goneAt!)
        : known(step.added)
          ? reason("added", step.added)
          : null,
    };
  });
  const counted = all.filter(({ state }) => state !== "dropped");
  const isDone = now.done === now.n;
  return {
    ...{ id: PLAN, workspace: HERE, number: 1, title: sc.project.v, from: "reported" },
    state: plan.pending ? "proposed" : isDone ? "done" : "active",
    features: sc.FEATS.map(({ id, name }, order) => ({
      ...{ id, name, after: [], order, percent: now.pf[id]! },
    })),
    steps: all,
    percent: {
      value: now.pct,
      done: counted.reduce((sum, { size, part }) => sum + size * part, 0),
      total: counted.reduce((sum, { size }) => sum + size, 0),
      estimate: !isDone,
      was: fellFrom(moment),
    },
    ...{ created: time(0), updated: time(heard), seq: 1 },
  };
}

/** What the percentage fell from, until it is higher again (`percent::was` of the host). */
function fellFrom(moment: Moment): Plan["percent"]["was"] {
  let held: Plan["percent"]["was"] = null;
  const changes = changesOfPlan(moment);
  for (const at of new Set(changes.map((change) => change.at))) {
    // One report can change several steps: what was in between was never on screen.
    const report = changes.filter((change) => change.at === at);
    const [from, to] = [report[0]!.before, report.at(-1)!.after];
    if (held && (to > held.value || to === 100)) held = null;
    // The change that took the most says why.
    const [most] = report.toSorted((a, b) => b.before - b.after - (a.before - a.after));
    if (!held && to < from) held = { value: from, reason: most?.reason ?? "", at };
  }
  return held && moment.now.pct <= held.value ? held : null;
}

// ---- the other projects ---------------------------------------------------------------------

/** An hour of the demo's day as a minute of the story. */
const minuteAt = (hour: number) => hour * 60 - sc.T0;

interface Far {
  plan: Plan;
  calls: Call[];
}

/** A project without an engine: its plan stands still, and its day says who worked when. */
function farOf(project: FarProject, heard: number, asks: { step: string } | null): Far {
  const workspace = workspaceOf(project.id);
  const lanes = sc.DAY.find(({ id }) => id === project.id)!.L.map(([ag, title, times], index) => ({
    ...{ ag, title, id: `${TOOL[ag]}/${project.id}-${index + 1}` },
    ...{
      from: minuteAt(times[0]![0]),
      to: times.at(-1)![1] === 24 ? null : minuteAt(times.at(-1)![1]),
    },
  }));
  const stopped = new Set(project.T.flatMap(({ st, ag }) => (st === "stop" ? [ag] : [])));
  /** Who works on it: the conversation named after it, else one of the same agent. */
  const owner = (ag: Who | undefined, name: string) =>
    lanes.find((lane) => lane.title === name) ?? lanes.find((lane) => lane.ag === ag);
  const idOf = (name: string) => `s${project.T.findIndex(({ t }) => t === name) + 1}`;

  const steps = project.T.map(({ t, st, ag, p = 0, after, from, size }, order): PlanStep => {
    const lane = st === "todo" ? undefined : owner(ag, t);
    const part = st === "done" ? 1 : p / 100;
    return {
      ...{ id: idOf(t), feature: idOf(t), name: t, size, after: after ? [idOf(after)] : [] },
      state: st === "done" || st === "todo" ? st : "doing",
      ...{ now: null, share: st === "todo" || st === "done" ? null : part, part, tasks: [] },
      // A step a conversation is named after was its work, whoever the plan names for it.
      owners: lane && (ag || lane.title === t) ? [lane.id] : [],
      started: timeOf(from) ?? (lane ? time(lane.from) : null),
      // The host gives a step that was reported as done its end.
      ended: st === "done" ? time(lane?.to ?? lane?.from ?? 0) : null,
      ...{ order, reason: null, minutes: null },
      by: { kind: "claim", conversation: lane?.id ?? null, at: time(lane?.from ?? 0) },
    };
  });
  const value = percent(steps);
  const plan: Plan = {
    ...{ id: `p-${project.id}`, workspace, number: 1, title: project.v },
    ...{ state: "active", from: "reported", steps },
    // Each of its steps is a feature: its day names them as such.
    features: steps.map(({ id, name, after, order, ...step }) => ({
      ...{ id, name, after, order, percent: percent([step]) },
    })),
    percent: {
      value,
      done: steps.reduce((sum, { size, part }) => sum + size * part, 0),
      total: steps.reduce((sum, { size }) => sum + size, 0),
      ...{ estimate: true, was: null },
    },
    ...{ created: time(minuteAt(9)), updated: time(heard), seq: 1 },
  };

  const calls = lanes.map(({ id, ag, title, from, to }): Call => {
    // A step that stopped says that the conversations of the project ended.
    const over = stopped.size > 0 && known(to) && to <= heard;
    const waits = asks?.step === title;
    const works = to === null || heard < to;
    return withReach({
      ...{ id, project: workspace, origin: "called", run: null, agent: TOOL[ag] },
      ...{ conversation: id.slice(id.indexOf("/") + 1), session: 1, title },
      state: over ? "ended" : waits ? "waiting" : works ? "working" : "idle",
      ...{ called: time(from), ended: over ? { at: time(to), how: "closed" } : null },
      ...{ resume: null, reading: null },
    });
  });
  return { plan, calls };
}

// ---- requests -------------------------------------------------------------------------------

const nothing: Omit<ToolDetail, "command" | "cwd" | "input" | "reason"> = {
  ...{ kind: "tool", what: "command", name: "Bash", files: [], diff: null },
  ...{ connects: null, changes: null, undo: null, risk: [], rule: null },
};
const toolOf = (project: string, command: string, change: Partial<ToolDetail>): ToolDetail => ({
  ...nothing,
  ...{ command, cwd: `${HOME}/${project}`, input: { command }, reason: null },
  ...change,
});
const riskOf = (
  id: string,
  at: number,
  change: Pick<RiskSignal, "kind" | "severity" | "text" | "command">,
): RiskSignal => ({
  ...{ id: `risk-${id}`, event: null, approval: id, path: null, at },
  ...change,
});
/** A rule for every command that begins with these words. */
const offerOf = (words: string, risk: string[] = []): AppRequest["offers"][number] => ({
  text: coded("ask.offer.command", { words }, `${words} …`),
  rule: {
    ...{ match: { commandPrefix: words.split(" ") }, agent: "*", session: null },
    risk: risk as RiskSignal["kind"][],
  },
});
const run = (command: string) => coded("ask.title.run", { command }, `Run ${command}?`);

type Asked = Pick<AppRequest, "kind" | "via" | "title" | "can" | "detail"> & Partial<AppRequest>;

/** The requests of the story, each by the name the demo gives it. */
const ASKED: Record<string, (moment: Moment, at: number, language: Language) => Asked> = {
  plan: ({ now }) => ({
    ...{ id: "r-plan", kind: "plan", via: "approval", can: ["allow", "deny"] },
    title: coded("ask.title.plan", { title: sc.project.v }, `Plan: ${sc.project.v}`),
    detail: {
      ...{ kind: "plan", plan: PLAN, text: null, steps: now.n },
      size: Object.values(now.steps).reduce((sum, { size }) => sum + size, 0),
      // The others have not called yet.
      agents: [TOOL[sc.CONV.t1!.ag]],
      keeps: [...sc.REQ.plan.keep],
    },
  }),

  dep: (_, at) => {
    const { cmd, why, files } = sc.REQ.dep;
    const [file = "", other = ""] = files;
    const [name = ""] = cmd.split(" ").at(-1)!.split("@");
    const host = "registry.npmjs.org";
    const risk = riskOf("r-dep", at, {
      ...{ kind: "dependencies", severity: "warn", command: cmd },
      text: coded("risk.dependencies.two", { file, other }, `Changes ${file} and ${other}`),
    });
    return {
      ...{ id: "r-dep", kind: "tool", via: "approval", can: ["allow", "always", "deny"] },
      // The host leaves the version out of the title.
      title: coded("ask.title.install", { name }, `Install ${name}?`),
      offers: [offerOf(cmd.split(" ").slice(0, 2).join(" "), ["dependencies"])],
      detail: toolOf(sc.project.id, cmd, {
        reason: why,
        // How many lines change is known when it ran.
        files: files.map((path) => ({ path, added: 0, removed: 0 })),
        connects: coded("ask.connects.one", { host }, host),
        changes: coded("ask.changes.two", { path: file, other }, `${file} and ${other}`),
        undo: coded("ask.undo.package", {}, "Files yes, the package stays"),
        risk: [risk],
      }),
    };
  },

  date: (_, __, language) => {
    const { opts, rows } = sc.REQ.date;
    const [input] = rows[0]!;
    return {
      ...{ id: `${RUN}:${sc.F.csv}`, kind: "conflict", via: "run", can: ["answer"] },
      ...{ where: "window", agents: opts.map(({ v }) => TOOL[v]) },
      title: coded("ask.title.whichGives", { input }, `What should ${input} give?`),
      detail: {
        ...{ kind: "conflict", run: RUN, path: sc.F.csv },
        sides: opts.map(({ v, s }, index) => ({
          ...{ agent: "ab"[index]!, tools: [TOOL[v]] },
          // What the code gave when it ran. The demo writes the day out in words.
          ...{ answer: dateOf(input, rows[0]![index + 1]!), says: said(s, language) },
        })),
        checks: 53,
      },
    };
  },

  apply: (moment) => ({
    ...{ id: RUN_ALL, kind: "apply", via: "run", can: ["allow", "later"], where: "window" },
    title: coded("ask.title.apply", { title: sc.project.v }, `Apply: ${sc.project.v}`),
    detail: {
      ...{ kind: "apply", run: RUN_ALL },
      files: moment.line.files(moment.heard).map(({ file, add, del }) => ({
        ...{ path: file, added: add, removed: del, reason: null },
      })),
      checks: coded(
        "ask.checks.tests",
        { count: moment.now.tests.total },
        `${moment.now.tests.total} checks passed`,
      ),
      ...{ changed: false, shared: [], blocked: null },
    },
  }),

  danger: (_, at) => {
    const { cmd, total } = sc.REQ.danger;
    const risk = riskOf("r-danger", at, {
      ...{ kind: "mass-delete", severity: "danger", command: cmd },
      text: coded("risk.massDelete", { count: total }, `Deletes ${total} files`),
    });
    return {
      // Nothing dangerous is allowed for good.
      ...{ id: "r-danger", kind: "tool", via: "approval", can: ["allow", "deny"] },
      ...{ title: run(cmd), detail: toolOf(sc.project.id, cmd, { risk: [risk] }) },
    };
  },
};

/** `4월 3일` for `03/04/2026` as the program writes it: 2026-04-03. */
export function dateOf(input: string, answer: string): string {
  const [month, day] = answer.match(/\d+/g) ?? [];
  return [input.slice(-4), month?.padStart(2, "0"), day?.padStart(2, "0")].join("-");
}

export function requestsOf(moment: Moment, language: Language): AppRequest[] {
  const { now, before, heard } = moment;
  const base = (
    since: number,
  ): Omit<AppRequest, "id" | "kind" | "via" | "title" | "can" | "detail"> => ({
    ...{ project: HERE, call: null, session: 1, agent: "claude-code", subagent: null, step: null },
    ...{ at: time(since), where: "both", offers: [], state: "open", ended: null },
  });
  const own = before
    ? []
    : now.req.map(({ id, since, step = null }): AppRequest => {
        const made = ASKED[id];
        if (!made) throw new Error(`The host has no request like ${id}`);
        const conv = sc.REQ[id as keyof typeof sc.REQ].conv;
        const at = time(since);
        const asked = made(moment, at, language);
        // What waits for work in copies names no conversation: it is of all its agents.
        const call = asked.via === "run" ? null : callOf(conv);
        return { ...base(since), call, agent: TOOL[sc.CONV[conv]!.ag], step, id, ...asked };
      });

  // The other project asks from a minute of its own on, whatever happens here.
  const { SHOP } = sc;
  if (heard < SHOP.req.at) return own;
  const { calls, plan } = farOf(SHOP, heard, SHOP.req);
  const step = plan.steps.find(({ name }) => name === SHOP.req.step)!;
  return [
    ...own,
    {
      ...base(SHOP.req.at),
      ...{ id: "r-migrate", kind: "tool", via: "approval", project: workspaceOf(SHOP.id) },
      ...{ call: calls.find(({ title }) => title === SHOP.req.step)!.id, step: step.id },
      ...{ title: run(SHOP.req.cmd), can: ["allow", "always", "deny"] },
      offers: [offerOf(SHOP.req.cmd)],
      // What a script of the project changes, and how to undo that, nobody can tell from the command.
      detail: toolOf(SHOP.id, SHOP.req.cmd, { reason: SHOP.req.why }),
    },
  ];
}

// ---- conversations and projects -------------------------------------------------------------

function callsOf(moment: Moment): Call[] {
  const { now, heard, before, ended } = moment;
  if (before) return [];
  const steps = Object.values(now.steps);
  // The others take their steps once the plan is accepted.
  const began = eventsOf(moment).find(({ event }) => event.kind === "wait")?.event.until ?? null;
  return Object.entries(sc.CONV).flatMap(([id, { ag, f }], index): Call[] => {
    const isFirst = index === 0;
    if (!isFirst && began === null) return [];
    const call = callOf(id);
    const over = ended?.conv === id && ended.at <= heard ? ended : null;
    const own = steps.filter((step) => ownersOf(step).includes(id));
    // A question about two versions waits for both of their agents.
    const waits =
      own.some(({ st }) => st === "wait") || (isFirst && now.req.some((one) => !one.step));
    const isCopy = Object.values(sc.STEPS).some((step) => step.conv === id && step.tree);
    return [
      withReach({
        ...{ id: call, project: HERE, origin: isCopy ? "app" : "called", run: isCopy ? RUN : null },
        ...{ agent: TOOL[ag], conversation: id, session: index + 1 },
        title: isCopy ? RUN_TITLE : sc.FEATS.find((feature) => feature.id === f)!.name,
        state: over
          ? "ended"
          : waits
            ? "waiting"
            : own.some(({ st }) => st === "run")
              ? "working"
              : "idle",
        called: isFirst ? time(0) : began!,
        ended: over && { at: time(over.at), how: "closed" },
        ...{ resume: over && `claude --resume ${id}`, reading: null },
      }),
    ];
  });
}

/** Everything `app.state` answers at a scene, with the settings that open its screen. */
export function stateOf(name: string, language: Language): { moment: Moment; sample: Sample } {
  const moment = momentOf(name);
  const { heard, mode, before } = moment;
  const requests = requestsOf(moment, language);
  const shop = farOf(sc.SHOP, heard, heard < sc.SHOP.req.at ? null : sc.SHOP.req);
  const notes = farOf(sc.NOTES, heard, null);
  const calls = [...callsOf(moment), ...shop.calls, ...notes.calls];
  const projects = [sc.project.id, sc.SHOP.id, sc.NOTES.id].map((project): Project => {
    const id = workspaceOf(project);
    const own = calls.filter((call) => call.project === id).map(({ called }) => called);
    // Before it is called today, the last call was that of the morning.
    const [[, , times]] = sc.DAY.find((day) => day.id === project)!.L as [
      (typeof sc.DAY)[0]["L"][0],
    ];
    const called = Math.max(...own, time(minuteAt(times[0]![0])));
    return {
      ...{ id, name: project, above: null, root: `${HOME}/${project}`, branch: "main", git: true },
      ...{ called, opened: called },
      waiting: requests.filter((request) => request.project === id).length,
      checks: { set: null, found: null },
      joins: true,
    };
  });

  // The agents of this computer and the rest of the settings are those of the drafts.
  const { settings, agents } = sampleOf(addressOf(`${mode}:ask`), language);
  const isCopying = calls.some(({ run, state }) => run !== null && state === "working");
  return {
    moment,
    sample: {
      now: time(heard),
      settings: {
        ...settings,
        ...{ screens: { lite: "canvas", pro: "timeline" }, project: workspaceOf(moment.project) },
      },
      agents,
      state: {
        ...{
          seq: 1,
          projects,
          calls,
          requests,
          running: isCopying ? 1 : 0,
          runs: 1,
          records: null,
        },
      },
      plans: {
        [HERE]: before ? null : planOf(moment),
        [shop.plan.workspace]: shop.plan,
        [notes.plan.workspace]: notes.plan,
      },
      older: [],
    },
  };
}
