// The screens of Lite beside the approved drafts (docs/desktop.md chapter 11). The sample knows the
// plan of each moment. What it leaves out, because only the drafts' drawing has it, is said here.
import type { AppEvent, Call } from "../../../shared/app.ts";
import type { PlanStep } from "../../../shared/plan.ts";
import type { View } from "../harness.ts";
import { planAsText } from "../asks/table.ts";
import { reachOf } from "../../../ui/state/testing.ts";
import { drafts, type Sample } from "../sample.ts";
import type { Shot } from "../table.ts";

type Pair = readonly [en: string, ko: string];
type Change = (sample: Sample) => void;

const PROJECT = "w-expense-cli";
const MINUTE = 60_000;

/** The language of a sample, seen from its plans. */
export const sayIn = (sample: Sample) => {
  const isKorean = /[가-힣]/.test(JSON.stringify(sample.plans));
  return ([en, ko]: Pair): string => (isKorean ? ko : en);
};
const stepOf = (sample: Sample, id: string): PlanStep => {
  const step = sample.plans[PROJECT]?.steps.find((one) => one.id === id);
  if (!step) throw new Error(`The sample has no step ${id}`);
  return step;
};

/** In a finished plan nobody works. */
const idle: Change = (sample) => {
  for (const call of sample.state.calls) call.state = "idle";
};
/** The conversation that asks to start the plan of `lite:plan`. */
export const planner = (sample: Sample, state: Call["state"]): Call => ({
  ...{ id: "claude-code/limits", project: sample.settings.project!, origin: "called", run: null },
  ...{ agent: "claude-code", conversation: "limits", session: 1, title: "", state },
  ...{ called: sample.now, ended: null, resume: null, reading: null },
  reach: reachOf({ origin: "called", agent: "claude-code", state }),
});
/** The turn ended before the person started the plan (14.11). */
const notStarted: Change = (sample) => {
  sample.state.calls = [planner(sample, "idle")];
  sample.state.requests = [];
};
export const tasks: Change = (sample) => {
  const say = sayIn(sample);
  stepOf(sample, "a2").tasks = [
    { name: say(["Check what is left", "남은 금액 확인"]), done: true },
    { name: say(["Show the overspend", "초과 금액 표시"]), done: false },
    { name: say(["Stay silent without a limit", "한도가 없으면 지나가기"]), done: false },
  ];
};

/** The longest names an agent may give. */
export const long: Change = (sample) => {
  const say = sayIn(sample);
  const plan = sample.plans[PROJECT]!;
  const title = [
    "Version 0.4 with limits, receipts and a faster report for people with many years",
    "한도와 영수증, 그리고 여러 해를 쓴 사람도 빠르게 볼 수 있는 보고서가 들어가는 0.4 버전",
  ] as const;
  const [a2, b1, b2, c3] = ["a2", "b1", "b2", "c3"].map((id) => stepOf(sample, id));
  Object.assign(a2!, {
    name: say([
      "Recurring expenses that come back every ",
      "두 달에 한 번씩 돌아오는 정기 지출을 알아서 넣어 주는 기능",
    ]),
    now: say([
      "Building the warning that appears after every expense in a mo",
      "지출을 넣을 때마다 이번 달 한도를 넘었는지 확인해서 알려 주는 부분을 만들고 있음",
    ]),
    owners: ["claude-code/budget", "codex/bench"],
  });
  const { state, now, part, share, owners, started } = b2!;
  Object.assign(b1!, { state, now, part, share, owners, started, ended: null });
  b1!.name = say([
    "Read dates written as day, month and yea",
    "일, 월, 연도 순서로 적힌 날짜를 은행마다 다르게 읽어서 하나로 맞추기까",
  ]);
  c3!.name = "Internationalization_of_all_number_forma";
  const [limits, , csv] = plan.features;
  limits!.name = say([
    "Monthly limits per category and per perso",
    "분류마다 그리고 사람마다 따로 정하는 달마다의 예산 한도와 그 알림까지",
  ]);
  csv!.percent = 51;
  plan.percent.value = 46;
  plan.title = say(title);
  sample.state.projects[0]!.name = "expense-cli-for-the-whole-family-and-the-club";
};

const PROMPTS: Pair[] = [
  ["Open the photo", "사진 열기"],
  ["Read the text", "글자 읽기"],
  ["Find the amount", "금액 찾기"],
];
/** A conversation without a plan, and what it was asked for. */
export const conversation =
  (state: Call["state"]): Change =>
  (sample) => {
    const [call] = sample.state.calls;
    const project = sample.settings.project!;
    const id = "claude-code/receipts";
    const title = sayIn(sample)(["Read receipts", "영수증 읽기"]);
    sample.state.calls = [{ ...call!, id, project, title, state }];
    sample.state.requests = [];
  };
/**
 * What the host has of it, in a language: the instructions, and what the agent did last. It did not
 * finish those in `cut`.
 */
const events = (language: 0 | 1, now: number, cut: readonly number[]): AppEvent[] => {
  const event = (id: number, kind: AppEvent["kind"], minute: number, text: string, of: number) => ({
    ...{ id, kind, at: now - minute * MINUTE, until: null, ok: null, prompt: of },
    ...{ call: "claude-code/receipts", subagent: null, step: null },
    actor: { kind: "agent", agent: "claude-code" } as unknown as AppEvent["actor"],
    text: { code: "sample.text", args: {}, text },
    ...{ files: [], lines: null, tests: null, created: [], deleted: [] },
  });
  return [
    ...PROMPTS.map((text, i) => ({
      ...event(i + 1, "prompt", 13 - 4 * i, text[language], i + 1),
      ...(cut.includes(i + 1) && { stopped: now }),
    })),
    event(4, "read", 4, "src/receipts/total.mjs", PROMPTS.length),
    event(5, "edit", 1, "src/receipts/total.mjs", PROMPTS.length),
  ];
};
/** The instructions are asked for, not told: the page gets them in its own language. */
export const instructed = async (view: View, cut: readonly number[] = []): Promise<void> => {
  const [now, korean] = await view.page.evaluate(
    () => [window.harness.sample.now, document.documentElement.lang === "ko"] as const,
  );
  await view.page.evaluate(
    (all) => {
      window.madeHost = async (method, { kinds }) =>
        method === "app.events"
          ? {
              result: {
                events: all.filter(({ kind }) => (kinds as string[]).includes(kind)),
                more: false,
              },
            }
          : null;
    },
    events(korean ? 1 : 0, now, cut),
  );
  // Each news can be one of them.
  await view.put({});
  await view.page.locator(".lite-block").nth(2).waitFor();
};
/** The plan it wants to start with is only a text. */
const asksToStart: Change = (sample) => {
  planAsText("lite")(sample);
  for (const request of sample.state.requests) {
    request.call = "claude-code/receipts";
    request.title.text = sayIn(sample)(["Start with this plan?", "이 계획대로 시작할까요?"]);
  }
};

/** Names of 80 characters wherever a person or an agent gives one (15.3). */
const NAMES = {
  project: "expense-cli-for-the-whole-family-with-receipts-and-a-report-for-every-month-2026",
  branch: "feature/recurring-expenses-that-come-back-every-second-month-and-their-reminders",
  step: [
    "Recurring expenses that come back every second month, with a reminder before it",
    "두 달에 한 번씩 돌아오는 정기 지출을 알아서 넣고, 넣기 하루 전에 미리 알려 주며, 금액이 바뀌면 다시 물어보고 기록까지 남기는 기능 만들기",
  ],
  request: [
    "Install date-fns so that the last day of a month is right in every time zone too?",
    "어느 시간대에서나 달의 마지막 날을 바르게 계산하도록 date-fns 패키지를 설치하고, 이미 있는 계산을 모두 그것으로 바꿔도 괜찮을까요?",
  ],
  decision: [
    "Amounts are whole cents in every file, report and command, also after a refund.",
    "금액은 파일과 보고서와 명령 어디에서나 센트 단위의 정수로만 적고, 환불한 뒤에도, 다른 나라 돈을 바꿔 적을 때도 똑같이 지킨다.",
  ],
} as const;
export const names80: Change = (sample) => {
  const say = sayIn(sample);
  const project = sample.state.projects.find(({ id }) => id === PROJECT)!;
  project.name = NAMES.project;
  project.branch = NAMES.branch;
  for (const id of ["ax", "a2", "c3"]) {
    const step = sample.plans[PROJECT]!.steps.find((one) => one.id === id);
    if (step) step.name = say(NAMES.step);
  }
  for (const request of sample.state.requests) {
    const { kind, detail } = request;
    if (kind === "tool")
      request.title = { code: "sample.text", args: {}, text: say(NAMES.request) };
    if (detail.kind === "plan") detail.keeps = [say(NAMES.decision), ...detail.keeps];
  }
};

const all =
  (...changes: Change[]): Change =>
  (sample) =>
    changes.forEach((change) => change(sample));

/** The screen is a file of its own and comes a moment after the window. */
export const drawn = async ({ page }: View): Promise<void> => {
  await page.locator(".lite > *").first().waitFor();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
};
const line = (
  view: string,
  change?: Change,
  after?: (view: View) => Promise<unknown>,
  more?: Partial<Shot>,
): Shot => ({
  name: `lite-${view.replaceAll(":", "-")}`,
  draft: `lite:${view}`,
  ...(change && { open: { change } }),
  before: (page) => drawn(page).then(() => after?.(page)),
  ...more,
});
/**
 * The map of a window with a notice, beside the one the draft was drawn for: under a notice there is
 * less height, and a lower map stands closer together (11.3).
 */
const mapOf = (view: string): Shot => {
  const shot = line(view, undefined, ({ page }) =>
    page.setViewportSize({ width: 1440, height: 900 }),
  );
  return {
    ...{ ...shot, name: `lite-map-${view}` },
    ...{ piece: ".plan", of: ".lite", size: { width: 1440, height: 936 } },
  };
};
/** The projects that called LEMON. The pointer is gone from the menu, as in the draft. */
const openProjects = async ({ page }: View): Promise<void> => {
  await page
    .getByRole("banner")
    .getByRole("button", { name: /expense-cli/ })
    .click();
  await page.getByRole("menu").waitFor();
  await page.mouse.move(700, 600);
};

/** The person opens the request that is not the oldest. */
const openDate = async (view: View): Promise<void> => {
  await view.send({
    type: "show",
    project: PROJECT,
    call: null,
    request: "run-csv:src/io/csv.mjs",
  });
  await view.page.locator('[data-block="ax"].lite-later').waitFor();
};
/** Only this project has requests in the sample, and the draft begins with the sign-up. */
const shop: Change = (sample) => {
  sample.state.requests = [];
  const { features } = sample.plans["w-shop-web"]!;
  const row = (id: string) => drafts.BIG[id]![1];
  features.sort((a, b) => row(a.id) - row(b.id)).forEach((feature, i) => (feature.order = i));
};

export const SHOTS: Shot[] = [
  ...["start", "run", "plan", "ask"].map((view) => line(view)),
  line("pick", undefined, openDate),
  ...["apply", "grow"].map((view) => line(view)),
  line("open", tasks, ({ page }) => page.locator('[data-block="a2"] button').click()),
  line("far", shop),
  line("free", conversation("working"), instructed),
  line("done", idle),
  line("small"),
  ...["at:830", "at:850", "at:867", "at:871", "at:873", "at:878"].map((view) => line(view)),
  line("at:904", idle),
  line("projects", undefined, openProjects),
  ...["ended", "ended:narrow", "cleared", "trust"].map((view) => line(view)),
  mapOf("ended"),
  mapOf("cleared"),
  line("long", long),
  line("text", all(conversation("waiting"), asksToStart), instructed),
  { ...line("plan", notStarted), name: "lite-proposed" },
  // No draft has these names. They stand beside the draft of their moment.
  { ...line("ask", names80), name: "lite-names" },
  { ...line("plan", names80), name: "lite-names-plan" },
  { ...line("small", names80), name: "lite-names-small" },
];
