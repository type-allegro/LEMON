// The made-up project of the approved screens (docs/design/app) as the host would tell it: the
// shared types, in both languages, for each address of the drafts. The texts and the plan are those of
// the scripts the drafts are drawn with (drafts.ts), so both show the same.
import type {
  AppEvent,
  AppRequest,
  AppState,
  Call,
  Far,
  Output,
  Project,
  ToolDetail,
} from "../../shared/app.ts";
import { reachOf, withReach } from "../../ui/state/testing.ts";
import type { AgentFile, AgentState, AppSettings, Computer, Mode } from "../../shared/bridge.ts";
import type { Coded, Tool } from "../../shared/journal.ts";
import type { Plan, PlanStep, StepSize } from "../../shared/plan.ts";
import type { ApprovalRule } from "../../shared/session.ts";
import type { Canned } from "./bridge.ts";
import {
  at,
  conversation,
  drafts,
  HOME,
  sayIn,
  TOOL,
  type DraftWork,
  type FarStep,
  type Language,
  type Moment,
  type Who,
} from "./drafts.ts";
import { CARDS, hasList, LONG, talksOf, tasksOf } from "./pro/day.ts";
import type { Shown } from "./pro/host.ts";

export { drafts, type Language } from "./drafts.ts";

// ---- addresses ------------------------------------------------------------------------------

export interface Address {
  mode: Mode | "setup";
  view: string;
  /** Of the setup: the mode that is chosen, and the state of the agents. */
  pick?: Mode;
  state?: "mixed" | "files";
  /** Of `view=at`: minutes since midnight. */
  minute?: number;
  /** Of `view=settings`. */
  page?: string;
  /** `ended` and `settings` in the narrow window. `small` is a view of its own. */
  narrow?: boolean;
}

/**
 * `lite:ask`, `pro:small`, `setup:agents:pro:mixed`, `lite:at:850`, `pro:settings:rules`, and
 * with `narrow` at the end `lite:ended:narrow`.
 */
export function addressOf(text: string): Address {
  const [mode, view, ...rest] = text.split(":");
  if ((mode !== "lite" && mode !== "pro" && mode !== "setup") || !view)
    throw new Error(`${text} is no address of the drafts`);
  const narrow = rest.at(-1) === "narrow";
  if (narrow) rest.pop();
  const [third, fourth] = rest;
  if (view === "settings") return { mode, view, page: third ?? "general", narrow };
  if (mode === "setup")
    return {
      mode,
      view,
      pick: third === "pro" ? "pro" : "lite",
      state: fourth === "mixed" || fourth === "files" ? fourth : undefined,
    };
  return { mode, view, narrow, minute: third === undefined ? undefined : Number(third) };
}

/** The query of `docs/design/app/screens/index.html` for an address. */
export function draftQuery(address: Address, language: Language, theme: "light" | "dark"): string {
  const { mode, view, pick, state, minute, page, narrow } = address;
  const query = new URLSearchParams({ mode, view, lang: language });
  // The cards of the setup keep the look of their mode until the brightness is set by hand.
  const own = mode === "setup" && theme === (pick === "pro" ? "dark" : "light");
  if (!own) query.set("theme", theme);
  if (pick) query.set("pick", pick);
  if (state) query.set("state", state);
  if (minute !== undefined) query.set("m", String(minute));
  if (page) query.set("page", page);
  if (narrow) query.set("narrow", "1");
  return `?${query}`;
}

const CARD_VIEWS = Object.keys(CARDS);
/** The same cards in Lite, by its steps: which one asks, who, and what is done by then (extra.js, `moment`). */
const STEP_OF: Record<string, { step: string; who: Who; done?: string[] }> = {
  question: { step: "a3", who: "cc", done: ["ax"] },
  several: { step: "a3", who: "cc", done: ["ax"] },
  cursor: { step: "d1", who: "cu" },
  terminal: { step: "c3", who: "cx" },
};
const MOMENTS: Record<string, number> = {
  ...Object.fromEntries(
    ["ended", "cleared", "trust", "closing", "settings", "long"].map((v) => [`lite:${v}`, 867]),
  ),
  ...Object.fromEntries(CARD_VIEWS.map((view) => [`lite:${view}`, 873])),
  // Pro is drawn a little earlier or later than 14:31 where it shows a calm project.
  ...Object.fromEntries(["first", "empty"].map((view) => [`pro:${view}`, 828])),
  ...Object.fromEntries(
    ["calm", "reach", "menu", "pmenu", "task", "find", "undo", "rewind", "names", "checks"]
      .concat(
        "nogit",
        "work",
        "talk",
        "failed",
        CARD_VIEWS,
        "ended",
        "cleared",
        "trust",
        "closing",
        "settings",
      )
      .map((view) => [`pro:${view}`, 875]),
  ),
  "pro:apply": 873,
  "lite:run": 867,
  "lite:open": 867,
  "lite:plan": 830,
  "lite:apply": 873,
  "lite:grow": 878,
  "lite:done": 904,
};
const NOW = 871;

const isFar = (view: string) => ["far", "reading", "large"].includes(view);

/** What the window shows at an address: the project, the time and the name of the view. */
export function shownAt({ mode, view, minute, narrow }: Address): Shown {
  const name = isFar(view)
    ? "shop-web"
    : view === "empty" && mode === "pro"
      ? "new-idea"
      : "expense-cli";
  // The narrow drafts have the moment of `small`, whatever stands over it.
  const drawn = narrow ? NOW : MOMENTS[`${mode}:${view}`];
  return { project: `w-${name}`, minute: minute ?? drawn ?? NOW, view };
}
/** A conversation without a plan: Lite shows the way so far. */
const isFree = ({ mode, view }: Address) => mode === "lite" && (view === "free" || view === "text");

// ---- the project ----------------------------------------------------------------------------

const VERSION: Record<Tool, string> = {
  "claude-code": "2.1.349",
  codex: "0.177.4",
  cursor: "3.35.4",
};

const project = (name: string, called: number, change: Partial<Project> = {}): Project => ({
  id: `w-${name}`,
  name,
  above: null,
  root: `${HOME}/${name}`,
  branch: "main",
  git: true,
  called: at(called),
  opened: at(called),
  waiting: 0,
  checks: { set: null, found: null },
  joins: true,
  ...change,
});

/** Which conversation works on the steps of a row: its task, by the agent. */
const TASK_OF_ROW: Record<string, string> = { a: "budget", b: "csv", c: "bench", d: "readme" };
/** The task of Pro a step of Lite's plan belongs to. The name of a task stays what it is. */
export const taskOf = (step: string): string =>
  TASK_OF_ROW[/^[a-d][x\d]$/.test(step) ? step[0]! : ""] ?? step;
const HAS_WORK: [task: string, who: Who, began: number][] = [
  ["budget", "cc", 842],
  ["csv", "cx", 832],
  ["csv", "cc", 832],
  ["bench", "cx", 848],
  ["readme", "cu", 864],
];

/** A paired computer with what its host has, by the IDs of that host (docs/inside.md section 9.3). */
export interface FarSample {
  computer: Computer;
  /** The answer to its `app.state`, without a plan. */
  state: Required<Omit<AppState, "plan">>;
  /** The plan of each project there, by the ID that host gives it. */
  plans: Record<string, Plan | null>;
  /** All else its host answers, as `OpenOptions.answers` has it for the host of this computer. */
  answers: Record<string, Canned>;
  /** By the project. */
  events: Record<string, AppEvent[]>;
  /** The number of the journal an event came with, by its ID. One that is not here was there at first. */
  stored: Record<number, number>;
  /** The whole texts, by the event. */
  words: Record<number, string>;
  outputs: Record<number, Output>;
  /** The conversations of the sample that are there: the host of this computer has none of their events. */
  has: string[];
}

export interface Sample {
  /** What the clock of the page says. */
  now: number;
  settings: AppSettings;
  agents: AgentState[];
  /** The answer to `app.state`, without a plan. */
  state: Required<Omit<AppState, "plan">>;
  /** The plan of each project. */
  plans: Record<string, Plan | null>;
  /** Plans that were replaced or finished before, the newest first. The drafts show none. */
  older: Plan[];
  /** The paired computers, and how this one is named there. Without them no window hears of any. */
  far?: { self: Far; computers: FarSample[] };
}

const round = (part: number, all: number) => (all === 0 ? 0 : Math.round((part / all) * 100));
/** The rule of docs/desktop.md section 8.4: the sizes added up, dropped steps left out. */
export function percentOf(steps: readonly PlanStep[]) {
  const counted = steps.filter((step) => step.state !== "dropped");
  const total = counted.reduce((sum, step) => sum + step.size, 0);
  const done = counted.reduce((sum, step) => sum + step.size * step.part, 0);
  return { value: round(done, total), done, total };
}

function planOf(
  id: string,
  workspace: string,
  title: string,
  features: Omit<Plan["features"][number], "percent">[],
  steps: PlanStep[],
  now: number,
): Plan {
  const percent = percentOf(steps);
  return {
    id,
    workspace,
    number: 1,
    title,
    state: percent.value === 100 ? "done" : "active",
    from: "reported",
    features: features.map((feature) => ({
      ...feature,
      percent: percentOf(steps.filter((step) => step.feature === feature.id)).value,
    })),
    steps,
    percent: { ...percent, estimate: percent.value < 100, was: null },
    created: at(830),
    updated: at(now),
    seq: 1,
  };
}

const step = (id: string, feature: string, name: string, change: Partial<PlanStep>): PlanStep => ({
  id,
  feature,
  name,
  size: 1,
  after: [],
  state: "todo",
  now: null,
  share: null,
  tasks: [],
  owners: [],
  started: null,
  ended: null,
  order: 0,
  by: { kind: "claim", conversation: null, at: at(830) },
  reason: null,
  part: 0,
  ...change,
});

export function sampleOf(address: Address, language: Language): Sample {
  const { mode, view, pick, state } = address;
  const say = sayIn(language);
  const pro = mode === "pro";
  const L = (en: string, ko: string) => say([en, ko]);
  const coded = (text: string): Coded => ({ code: "sample.text", args: {}, text });
  const { project: shown, minute: now } = shownAt(address);
  const { S, ROWS, M, TWIN, BIG, CHANGES, TASKS } = drafts;

  // The plan of the project at this moment, as `plan` of lite.js draws it.
  function version(moment: Moment): Plan {
    const ids = moment.gone ? [...moment.ids, moment.gone] : moment.ids;
    const steps = ids.map((id, order): PlanStep => {
      const draft = S[id];
      if (!draft) throw new Error(`The drafts have no step ${id}`);
      const row = id[0] ?? "";
      const work = moment.all ? 1 : moment.st[id];
      const after = [...(draft.from ?? []), ...(draft.under ? [draft.under] : [])];
      const twin = TWIN[id];
      const by = typeof work === "object" ? work.who : work && twin ? [twin] : [];
      const task = TASK_OF_ROW[row] ?? "";
      const owner = conversation(task, by[0] ?? "cc");
      const gone = id === moment.gone;
      return step(id, row, say(draft.t), {
        size: draft.w as StepSize,
        after: after.filter((one) => moment.ids.includes(one)),
        state: gone ? "dropped" : work === 1 ? "done" : work ? "doing" : "todo",
        now: typeof work === "object" ? say(work.now) || null : null,
        share: typeof work === "object" ? work.p : null,
        part: gone || !work ? 0 : work === 1 ? 1 : work.p,
        owners: by.map((who) => conversation(task, who)),
        started: typeof work === "object" ? at(now - work.n) : work ? at(840) : null,
        ended: work === 1 ? at(now - 5) : null,
        order,
        reason: gone
          ? {
              kind: "dropped",
              text: L("Dropped, reading is fast now", "읽기가 빨라져 뺌"),
              at: at(now - 1),
              conversation: conversation("bench", "cx"),
            }
          : draft.why
            ? {
                kind: "added",
                text: say(draft.why),
                // The drafts leave the reason out soon after. The app says it for ten minutes (11.2).
                at: at(moment.fresh?.includes(id) ? now - 2 : now - 11),
                conversation: owner,
              }
            : null,
      });
    });
    const features = Object.entries(ROWS).map(([id, name], order) => ({
      id,
      name: say(name),
      after: [],
      order,
    }));
    const plan = planOf(
      "p-04",
      "w-expense-cli",
      L("Version 0.4", "0.4 버전"),
      features,
      steps,
      now,
    );
    if (moment.was)
      plan.percent.was = {
        value: plan.percent.value + moment.was,
        reason: L("the plan grew", "계획이 늘어남"),
        at: at(now - 1),
      };
    if (view === "plan") plan.state = "proposed";
    return plan;
  }

  function far(): Plan {
    const ids = Object.keys(BIG);
    const features = ids.map((id, order) => {
      const [, , , name, from] = BIG[id] as FarStep;
      return { id, name: say(name), after: from ? [from] : [], order };
    });
    const steps = ids.map((id, order) => {
      const [, , part, name, , who] = BIG[id] as FarStep;
      return step(`${id}-1`, id, say(name), {
        part,
        share: part > 0 && part < 1 ? part : null,
        state: part === 1 ? "done" : part > 0 ? "doing" : "todo",
        owners: who ? [conversation(id, who)] : [],
        started: part > 0 ? at(now - 30) : null,
        order,
      });
    });
    return planOf("p-10", "w-shop-web", L("Version 1.0", "1.0 버전"), features, steps, now);
  }

  // Pro is drawn by its tasks: each is a step here, and has the track of the same name.
  function byTask(): Plan | null {
    const tasks = tasksOf(shown, language, view).filter(({ began }) => began <= now);
    if (tasks.length === 0) return null;
    const names: Record<string, string> = {
      ...Object.fromEntries(Object.entries(ROWS).map(([id, name]) => [id, say(name)])),
      e: L("Small things", "작은 일"),
      now: L("Orders and payments", "주문과 결제"),
      done: L("Shop pages", "상점 화면"),
    };
    const features = [...new Set(tasks.map(({ feature }) => feature))].map((id, order) => ({
      ...{ id, name: names[id] ?? id, after: [], order },
    }));
    const steps = tasks.map((task, order) => {
      const over = task.ended !== null && task.ended <= now;
      return step(task.id, task.feature, task.name, {
        ...{ size: task.size, state: over ? "done" : "doing", part: over ? 1 : task.part },
        owners: task.who.map((who) => conversation(task.id, who)),
        ...{ started: at(task.began), ended: over ? at(task.ended!) : null, order },
      });
    });
    const far = isFar(view);
    const title = far ? L("Version 1.0", "1.0 버전") : L("Version 0.4", "0.4 버전");
    return planOf(far ? "p-10" : "p-04", shown, title, features, steps, now);
  }

  // ---- requests ---------------------------------------------------------------------------

  const request = (
    id: string,
    stepId: string,
    who: Who,
    minutes: number,
    change: Pick<AppRequest, "kind" | "via" | "title" | "can" | "detail"> & Partial<AppRequest>,
  ): AppRequest => {
    // A step of Lite's plan belongs to the task of its row; Pro names the task itself.
    const task = taskOf(stepId);
    return {
      id,
      project: shown,
      call: conversation(task, who),
      session: 1,
      agent: TOOL[who],
      subagent: null,
      step: pro ? task : stepId,
      at: at(now - minutes),
      where: "both",
      offers: [],
      modes: [],
      state: "open",
      ended: null,
      ...change,
    };
  };
  const files = (key: string) =>
    (CHANGES[key]?.files ?? []).map(({ p, d, why }) => ({
      path: p,
      added: d.filter((line) => line.startsWith("+")).length,
      removed: d.filter((line) => line.startsWith("-")).length,
      reason: why ? say(why) : null,
    }));

  const offer = (words: string, text: Coded): AppRequest["offers"][number] => ({
    text,
    rule: {
      match: { commandPrefix: words.split(" ") },
      agent: "*",
      session: null,
      risk: ["dependencies"],
    },
  });
  const install = (): AppRequest => {
    const long = pro && view === "long";
    const command = long ? LONG.command : "npm install date-fns@4";
    const detail: ToolDetail = {
      kind: "tool",
      what: "command",
      name: "Bash",
      command,
      cwd: `${HOME}/expense-cli`,
      files: [
        { path: "package.json", added: 1, removed: 0 },
        { path: "package-lock.json", added: 0, removed: 0 },
      ],
      diff: '   "dependencies": {\n+    "date-fns": "^4.1.0"\n   }',
      input: { command },
      reason: L(
        "Month boundaries in local time are easier with it.",
        "현지 시간으로 월 경계를 다루기가 더 간단합니다.",
      ),
      connects: {
        code: "ask.connects.one",
        args: { host: "registry.npmjs.org" },
        text: "registry.npmjs.org",
      },
      changes: coded("package.json, package-lock.json"),
      undo: coded(L("Files yes, the package stays", "파일은 가능, 패키지는 남음")),
      risk: [],
      rule: null,
    };
    return request("r-install", "ax", "cc", 2, {
      kind: "tool",
      via: "approval",
      title: long
        ? coded(say(LONG.request))
        : {
            code: "ask.title.install",
            args: { name: "date-fns" },
            text: "Install date-fns?",
          },
      can: ["allow", "always", "deny"],
      offers: [
        offer(command, coded(command)),
        offer("npm install", {
          code: "ask.offer.command",
          args: { words: "npm install" },
          text: "npm install …",
        }),
      ],
      detail,
    });
  };
  /** Both agents changed the same lines of csv.mjs, and the person says which version counts. */
  const which = (): AppRequest =>
    request("run-csv:src/io/csv.mjs", "b3", "cx", 1, {
      kind: "conflict",
      via: "run",
      agents: ["codex", "claude-code"],
      title: coded(L("What day is 03/04/2026?", "03/04/2026은 며칠인가요?")),
      can: ["answer"],
      detail: {
        kind: "conflict",
        run: "run-csv",
        path: "src/io/csv.mjs",
        sides: [
          {
            agent: "a",
            tools: ["codex"],
            answer: L("3 April", "4월 3일"),
            says: L(
              `Day first, as in the bank’s ${mode === "lite" ? "sample file" : "file"}`,
              "은행 예시 파일처럼 일을 먼저",
            ),
          },
          {
            agent: "b",
            tools: ["claude-code"],
            answer: L("4 March", "3월 4일"),
            says: L("Month first, as before", "예전 방식대로 월을 먼저"),
          },
        ],
        checks: 53,
      },
    });
  const begin = (plan: Plan): AppRequest =>
    request("r-plan", "a1", "cc", 0, {
      kind: "plan",
      via: "approval",
      step: null,
      title: coded(L("Start with this plan?", "이 계획대로 시작할까요?")),
      can: ["allow", "answer"],
      detail: {
        kind: "plan",
        plan: plan.id,
        text: null,
        lastMessage: null,
        steps: plan.steps.length,
        size: plan.percent.total,
        agents: ["claude-code", "codex", "cursor"],
        keeps: [
          L("Amounts are whole cents", "금액은 센트 단위 정수"),
          L("Column order of `expense list`", "`expense list`의 열 순서"),
        ],
      },
    });
  const apply = (): AppRequest =>
    request(pro ? "run-csv" : "r-apply", "b4", "cx", 0, {
      kind: "apply",
      via: "run",
      title: coded(L("Apply to main?", "main에 적용할까요?")),
      can: ["allow", "later"],
      detail: {
        kind: "apply",
        run: "run-csv",
        files: files("csv"),
        checks: coded(L("53 checks passed", "검사 53개 통과")),
        changed: false,
        blocked: null,
        shared: [],
      },
    });

  /** The large project: a command that changes the database on this computer. */
  const migrate = (): AppRequest =>
    request("r-migrate", "refund", "cc", 3, {
      kind: "tool",
      via: "approval",
      title: coded(L("Add a column to refunds?", "환불 표에 열을 추가할까요?")),
      can: ["allow", "always", "deny"],
      offers: [offer("npm run migrate", coded("npm run migrate"))],
      detail: {
        ...{ kind: "tool", what: "command", name: "Bash", command: "npm run migrate" },
        cwd: `${HOME}/shop-web`,
        files: [],
        diff: null,
        input: { command: "npm run migrate" },
        reason: L(
          "Partial amounts need a place of their own.",
          "나눠 환불한 금액을 적을 곳이 필요합니다.",
        ),
        // What a script of the project reaches, changes or undoes nobody can tell from the command
        // (section 7.13, `rows` in host/src/approval/card.rs).
        ...{ connects: null, changes: null, undo: null },
        ...{ risk: [], rule: null },
      },
    });
  /** Who asks on the cards that have a moment of their own. Their lines say what is asked. */
  const asked = (task: string, who: Who): AppRequest =>
    request("r-card", task, who, 1, {
      ...{ kind: "question", via: "question", title: coded(""), can: ["answer"] },
      detail: { kind: "question", questions: [], why: null },
    });

  // ---- all together -----------------------------------------------------------------------

  const card = pro ? undefined : STEP_OF[view];
  const moment = ((): Moment => {
    const drawn = M[now] ?? (M[NOW] as Moment);
    if (!card) return drawn;
    const before = drawn.st[card.step];
    const did: DraftWork["now"] = typeof before === "object" ? before.now : ["", ""];
    const over = Object.fromEntries(["b4", ...(card.done ?? [])].map((id) => [id, 1] as const));
    const asks: DraftWork = { p: 0.3, who: [card.who], n: 1, now: did };
    return { ...drawn, st: { ...drawn.st, ...over, [card.step]: asks } };
  })();
  const plan = version(moment);
  const requests = ((): AppRequest[] => {
    if (view === "plan") return [begin(plan)];
    if (view === "apply" || (view === "at" && now === 873)) return [apply()];
    if (card) return [asked(card.step, card.who)];
    // Every project whose conversations called LEMON, and one of them waits too.
    if (view === "projects" && !pro)
      return [
        ...[install(), which()],
        { ...migrate(), project: "w-shop-web", step: "refund-1", at: at(now) },
      ];
    if (pro && isFar(view)) return [migrate()];
    if (pro && CARDS[view]) return [asked(CARDS[view].task, CARDS[view].who)];
    return now === NOW ? [install(), which()] : [];
  })();
  const waitsIn = (id: string) => requests.filter((one) => one.project === id).length;
  const none =
    (mode === "lite" && view === "start") ||
    (mode === "pro" && view === "first") ||
    view === "versions";
  // Claude Code's conversation has ended, or another one began in its terminal (sections 5.9, 14.2).
  const left = view === "ended" ? "closed" : view === "cleared" ? "cleared" : null;
  const talks = pro
    ? talksOf(shown, language, view)
    : HAS_WORK.map(([task, who, began]) => ({
        ...{ task, who, title: say(TASKS[task]?.title ?? ["", ""]), run: null, began, ended: null },
      }));
  const calls = talks
    .filter(({ began }) => began <= now)
    .map(({ task, who, title, run, began, ended }): Call => {
      const id = conversation(task, who);
      const waits = requests.some((one) => one.call === id || one.id.startsWith(`${run}`));
      const over = ended !== null && ended <= now;
      const gone = who === "cc" && !over ? left : null;
      return withReach({
        id,
        project: pro ? shown : "w-expense-cli",
        origin: run ? "app" : "called",
        run,
        agent: TOOL[who],
        conversation: task,
        session: 1,
        title,
        state: over || gone ? "ended" : waits ? "waiting" : "working",
        called: at(began),
        // It ended a moment before the picture, in the middle of what its agent did.
        ended: over ? { at: at(ended), how: "closed" } : gone && { at: at(now - 0.4), how: gone },
        resume: gone && "claude --resume 5f0c2a9e",
        reading: null,
      });
    });
  if (view === "empty" && pro)
    calls.push({
      ...{ id: "claude-code/new-idea", project: shown, origin: "called", run: null },
      ...{ agent: "claude-code", conversation: "new-idea", session: 1, title: "new-idea" },
      ...{ state: "idle", called: at(now), ended: null, resume: null, reading: null },
      reach: reachOf({ origin: "called", agent: "claude-code", state: "idle" }),
    });

  return {
    now: at(now),
    settings: {
      setup: mode !== "setup",
      mode: mode === "setup" ? (pick ?? "lite") : mode,
      // The approved drafts of docs/design/app are the map and the workbench.
      screens: { lite: "map", pro: "workbench" },
      language: "system",
      brightness: "mode",
      notify: { requests: true, finished: true },
      editor: null,
      panels: {},
      project: none || mode === "setup" ? null : shown,
      zoom: 1,
      keptClosed: 0,
      updates: true,
      reachable: false,
    },
    agents: agentsOf(state === "mixed", mode !== "setup", view === "trust" || view === "settings"),
    state: {
      seq: 1,
      projects:
        none || mode === "setup"
          ? []
          : [
              ...(shown === "w-new-idea"
                ? [project("new-idea", 828, { git: false, branch: null })]
                : []),
              project("expense-cli", 864, {
                waiting: waitsIn("w-expense-cli"),
                ...(view === "nogit" && { git: false, branch: null }),
                // Only where conversations are called by hand is a new one in the terminal told.
                ...(view === "cleared" && { joins: false }),
                ...(view === "long" && pro && { name: LONG.project, branch: LONG.branch }),
              }),
              project("shop-web", 640, { waiting: waitsIn("w-shop-web") }),
              project("notes-api", 560),
              ...(view === "projects"
                ? [
                    project("expense-cli", 480, {
                      id: "w-expense-cli-2025",
                      above: "work/2025",
                      root: `${HOME}/work/2025/expense-cli`,
                    }),
                  ]
                : []),
            ],
      calls: none ? [] : calls,
      requests,
      running: hasList(view) && view !== "failed" && pro ? 1 : 0,
      runs: 1,
      records: null,
    },
    older: [],
    plans: pro
      ? { [shown]: none ? null : byTask() }
      : {
          "w-expense-cli": isFree(address) ? null : plan,
          "w-shop-web": far(),
          "w-notes-api": null,
        },
  };
}

/**
 * The agents of this computer. `mixed`: Codex is signed out, Cursor is not installed. `untrusted`:
 * the person has not trusted the hooks in Codex yet.
 */
function agentsOf(mixed: boolean, connected: boolean, untrusted: boolean): AgentState[] {
  const file = (path: string, adds: AgentFile["adds"]): AgentFile => ({
    path,
    adds,
    state: connected ? "connected" : "absent",
    problem: null,
  });
  const files: Record<Tool, AgentFile[]> = {
    "claude-code": [
      file("~/.claude/settings.json", ["hooks", "permission"]),
      file("~/.claude.json", ["server"]),
      file("~/.claude/skills/lemon/SKILL.md", ["skill"]),
    ],
    codex: [
      file("~/.codex/hooks.json", ["hooks"]),
      file("~/.codex/config.toml", ["server"]),
      file("~/.codex/skills/lemon/SKILL.md", ["skill"]),
    ],
    cursor: [
      file("~/.cursor/hooks.json", ["hooks"]),
      file("~/.cursor/mcp.json", ["server"]),
      file("~/.cursor/cli-config.json", ["permission"]),
    ],
  };
  const folder: Record<Tool, string> = {
    "claude-code": "~/.claude",
    codex: "~/.codex",
    cursor: "~/.cursor",
  };
  return (["claude-code", "codex", "cursor"] as const).map((agent) => {
    const missing = mixed && agent === "cursor";
    return {
      agent,
      version: missing ? null : VERSION[agent],
      signedIn: missing ? "unknown" : mixed && agent === "codex" ? "no" : "yes",
      connected: connected ? "yes" : "no",
      folders: missing ? [] : [{ path: folder[agent], files: files[agent] }],
      trust: untrusted && agent === "codex" ? "needed" : "ok",
    };
  });
}

// ---- what is always allowed (docs/inside.md section 6) --------------------------------------

/** A rule as the host tells it: of the project on screen, for a command, and without its use. */
export const ruleOf = (id: string, change: Partial<ApprovalRule> = {}): ApprovalRule => ({
  id,
  workspace: "w-expense-cli",
  agent: "*",
  toolName: "Bash",
  match: { commandPrefix: ["npm", "test"] },
  session: null,
  risk: [],
  created: 0,
  seq: 1,
  ...change,
});

/** A command that no line of a card and none of the settings has room for. */
export const LONG_WORDS = [
  ...["npm", "run", "report", "--"],
  ...["--input=fixtures/accounts/2026-12/all-accounts-of-the-year.csv", "--format=json"],
  "--output=out/report-of-the-year.json",
];

/** Rules of the project and of all projects, with every form of how often one was used. */
export function rulesAt(now: number): ApprovalRule[] {
  const moment = (daysAgo: number, hours: number, minutes: number) => {
    const day = new Date(now);
    return new Date(
      ...([day.getFullYear(), day.getMonth(), day.getDate() - daysAgo, hours, minutes] as const),
    ).getTime();
  };
  const command = (id: string, words: string, change: Partial<ApprovalRule>) =>
    ruleOf(id, { match: { commandPrefix: words.split(" ") }, ...change });
  const all = { workspace: "*" };
  return [
    command("p-test", "npm test", { used: 12, last: moment(0, 14, 2) }),
    command("p-install", "npm install", { used: 1, last: moment(1, 9, 30) }),
    ruleOf("p-folder", { toolName: "Edit", match: { pathGlob: "test/**" }, used: 0, last: null }),
    command("p-long", LONG_WORDS.join(" "), { used: 3, last: moment(40, 11, 5) }),
    command("a-status", "git status", { ...all, used: 208, last: moment(0, 13, 48) }),
    command("a-log", "git log", { ...all, used: 2, last: moment(1, 18, 0) }),
    ruleOf("a-docs", {
      ...{ ...all, agent: "claude-code", toolName: "Edit", match: { pathGlob: "docs/**" } },
      ...{ used: 0, last: null },
    }),
  ];
}

/** The host offers the whole of a long command, and its first words. */
export function offerLong(request: AppRequest): void {
  const [first] = request.offers;
  if (!first) throw new Error(`${request.id} has no offer`);
  const words = LONG_WORDS.slice(0, 3);
  request.offers = [
    {
      text: { code: "sample.text", args: {}, text: LONG_WORDS.join(" ") },
      rule: { ...first.rule, match: { commandPrefix: [...LONG_WORDS] } },
    },
    {
      text: {
        ...{ code: "ask.offer.command", args: { words: words.join(" ") } },
        text: `${words.join(" ")} …`,
      },
      rule: { ...first.rule, match: { commandPrefix: words } },
    },
  ];
}
