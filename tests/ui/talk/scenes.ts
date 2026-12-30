// The tab `Conversation` of the timeline in each of its states: a scene of the reference's story with what
// the host tells of the work that was started in the app. Synthetic data only.
import type { AppRequest, Call } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Canned } from "../bridge.ts";
import type { Harness, OpenOptions, Size, View } from "../harness.ts";
import type { Sample } from "../sample.ts";
import { time } from "../story/engine.ts";
import { storyOf } from "../story/host.ts";
import { answersOf, settled } from "../bench/open.ts";

export const PROJECT = "w-expense-cli";
/** Called with `/lemon app`; the first of them is the one that is followed. */
export const CLAUDE = "claude-code/t1";
export const CODEX = "codex/t2";
export const CURSOR = "cursor/t5";
/** The two agents of the work in copies. */
export const COPY_A = "codex/t3";
export const COPY_B = "claude-code/t4";
export const RUN = "run-csv";
/** The prompt that is on screen with several lines. */
export const LONG = 6;
export const LINES = [
  "Make version 0.4:",
  "",
  "- a monthly budget limit with `limits.json`",
  "- dates of the CSV import, **both** bank formats",
  "- a faster report",
];

type RunChange = Partial<CodeRun> | ((run: CodeRun) => Partial<CodeRun>);

/** The work in copies as the host tells it at a scene, changed. */
export function runsOf(scene: string, change: RunChange): Canned {
  const { host } = storyOf(scene, "en");
  const told = host.answer("coderun.list", { workspace: PROJECT }) as {
    result: { runs: CodeRun[] };
  };
  const runs = told.result.runs.map((run) =>
    run.id === RUN ? { ...run, ...(typeof change === "function" ? change(run) : change) } : run,
  );
  return { result: { runs } };
}

const callsIn = (sample: Sample, of: (call: Call) => boolean, change: Partial<Call>): void =>
  sample.state.calls.filter(of).forEach((call) => Object.assign(call, change));
/** Nothing waits, and both agents of the copies are `state`. */
const calm =
  (state: Call["state"], more?: (sample: Sample) => void) =>
  (sample: Sample): void => {
    sample.state.requests = sample.state.requests.filter(({ project }) => project !== PROJECT);
    callsIn(sample, ({ run }) => run === RUN, { state });
    more?.(sample);
  };

const agentsWith =
  (letter: string, change: Partial<CodeRun["agents"][number]>) =>
  ({ agents }: CodeRun) => ({
    agents: agents.map((agent) => (agent.letter === letter ? { ...agent, ...change } : agent)),
  });

/** The request to apply the result of the copies, as the host makes it when their checks passed. */
const applies = (sample: Sample): void => {
  const request: AppRequest = {
    ...{ id: "r-ready", kind: "apply", via: "run", project: PROJECT, call: null, session: null },
    ...{ agent: "codex", agents: ["codex", "claude-code"], subagent: null, step: null },
    ...{ title: { code: "x", args: {}, text: "Apply: CSV" }, at: time(40), where: "window" },
    ...{ can: ["allow", "later"], offers: [], state: "open", ended: null },
    detail: {
      ...{ kind: "apply", run: RUN, changed: false, shared: [], blocked: null },
      files: [{ path: "src/io/csv.mjs", added: 12, removed: 3, reason: null }],
      checks: { code: "ask.checks.tests", args: { count: 53 }, text: "53 checks passed" },
    },
  };
  sample.state.requests = [...sample.state.requests, request];
};

export const OUTPUT = [
  "> expense-cli@0.3.2 test",
  "> node --test",
  "",
  "not ok 14 - 25/12/2025 is the 25th of December",
  "  expected: 2025-12-25",
  "  actual: 2026-01-12",
  "# pass 52",
  "# fail 1",
].join("\n");
export const REASON = "The agent did not answer for 10 minutes and was ended.";

export interface Scene extends Pick<OpenOptions, "answers" | "change"> {
  scene: string;
  /** The conversation that is chosen, null for the one that is followed. */
  call: string | null;
  /** The menu of the conversations is open. */
  menu?: true;
}

export const TABS = {
  called: { scene: "pro-now", call: null },
  menu: { scene: "pro-now", call: null, menu: true },
  codex: { scene: "pro-now", call: CODEX },
  cursor: { scene: "pro-now", call: CURSOR },
  // LEMON went on with a conversation that was called.
  lemon: {
    scene: "pro-now",
    call: null,
    change: calm("idle", (sample) =>
      callsIn(sample, ({ id }) => id === CLAUDE, {
        state: "working",
        reach: { by: "lemon", send: "now", why: null, hold: null },
      }),
    ),
  },
  ended: { scene: "pro-ended", call: CLAUDE },
  empty: {
    scene: "pro-now",
    call: null,
    answers: {
      "app.events": { result: { events: [], more: false, seq: 1 } },
    },
  },
  running: { scene: "pro-work", call: COPY_B },
  waiting: { scene: "pro-now", call: COPY_B },
  ready: {
    scene: "pro-now",
    call: COPY_B,
    change: calm("idle", applies),
    answers: {
      "coderun.list": runsOf("pro-now", { state: "verified", stage: "approve", block: null }),
    },
  },
  applied: {
    scene: "pro-now",
    call: COPY_A,
    change: calm("idle"),
    answers: {
      "coderun.list": runsOf("pro-now", {
        ...{ state: "approved", stage: "apply", block: null },
        applied: { files: ["src/io/csv.mjs"], at: time(40), change: "apply-1", episode: 1 },
      }),
    },
  },
  failed: {
    scene: "pro-now",
    call: COPY_B,
    change: calm("idle"),
    answers: {
      "coderun.list": runsOf("pro-now", (run) => ({
        ...{ state: "blocked", stage: "work", block: "taskFailed" },
        ...agentsWith("b", {
          ...{ state: "failed", attempt: 3 },
          failure: { code: "x", args: {}, text: REASON },
        })(run),
      })),
    },
  },
  checks: {
    scene: "pro-now",
    call: COPY_A,
    change: calm("idle"),
    answers: {
      "coderun.list": runsOf("pro-now", {
        ...{ state: "blocked", stage: "verify", block: "verifyFailed" },
        verification: {
          ...{ passed: false, command: "npm test", exitCode: 1, output: OUTPUT, at: time(40) },
          ...{ testsPassed: 52, testsFailed: 1 },
        },
      }),
    },
  },
  paused: {
    scene: "pro-now",
    call: COPY_B,
    change: calm("idle"),
    answers: { "coderun.list": runsOf("pro-now", { state: "running", block: null, hold: true }) },
  },
  interrupted: {
    scene: "pro-now",
    call: COPY_B,
    change: calm("idle"),
    answers: {
      "coderun.list": runsOf("pro-now", { state: "interrupted", block: null, interrupted: true }),
    },
  },
  stopped: {
    scene: "pro-now",
    call: COPY_B,
    change: calm("idle"),
    answers: { "coderun.list": runsOf("pro-now", { state: "cancelled", block: null }) },
  },
} as const satisfies Record<string, Scene>;
export type TabName = keyof typeof TABS;

export const WIDE: Size = { width: 1440, height: 900 };
export const NARROW: Size = { width: 360, height: 780 };

export interface TalkOptions extends OpenOptions {
  /** One of `TABS`. */
  at: TabName;
}

/** What the person chose in the timeline (ui/timeline/state.ts), after `change` if there is one. */
export const chosen = ({ page }: View, change: object = {}): Promise<Record<string, unknown>> =>
  page.evaluate(async (change) => {
    const { useTimeline } = await window.harness.app!.timeline();
    useTimeline.getState().set(change);
    return JSON.parse(JSON.stringify(useTimeline.getState())) as Record<string, unknown>;
  }, change);

/** Opens the tab in one of its states: at the right, or as the view of a narrow window. */
export async function openTalk(harness: Harness, options: TalkOptions): Promise<View> {
  const { at, size = WIDE, language = "en", answers, change, ...others } = options;
  const known: Scene = TABS[at];
  const view = await harness.open({
    ...{ ...others, language, size, scene: known.scene },
    answers: {
      ...answersOf(known.scene),
      "app.words": { result: { words: [{ event: LONG, text: LINES.join("\n") }] } },
      ...known.answers,
      ...answers,
    },
    change: (sample) => {
      known.change?.(sample);
      change?.(sample);
    },
  });
  const isNarrow = size.width < 720;
  await chosen(view, {
    ...{ call: known.call, right: "talk", tab: "time", at: null, wide: false },
    page: isNarrow ? "talk" : null,
  });
  await view.page.locator(".tl-talk").waitFor();
  await settled(view);
  if (known.menu) await view.page.locator("button.tl-talk-one").click();
  return view;
}
