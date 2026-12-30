// The requests in every state the drafts have, beside the drafts (tests/ui/shots.mjs). The sample of
// the harness has the first moment; what a state needs besides is said here, as the host says it.
import type { AppRequest, PlanDetail, QuestionDetail, ToolDetail } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { Canned } from "../bridge.ts";
import type { OpenOptions, View } from "../harness.ts";
import { taskOf, type Sample } from "../sample.ts";
import type { Shot } from "../table.ts";
import { all, EDITS, withModes } from "../cards/rare.ts";
import { showAsks } from "./page.ts";

type Change = NonNullable<OpenOptions["change"]>;
const MINUTE = 60_000;

const said = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });
/** The language of a sample, which its own texts have. */
const isKorean = ({ plans }: Sample) => /[가-힣]/.test(JSON.stringify(plans));
/** For the change of a sample, which is made in one go. A page says its language itself. */
let korean = false;
export const inItsLanguage: Change = (sample) => {
  korean = isKorean(sample);
};
const L = (english: string, other: string) => (korean ? other : english);

const tool = (command: string): ToolDetail => ({
  kind: "tool",
  what: "command",
  name: "Bash",
  command,
  cwd: null,
  files: [],
  diff: null,
  input: { command },
  reason: null,
  connects: null,
  changes: null,
  undo: null,
  risk: [],
  rule: null,
});

/**
 * A state has requests of its own; the first of the sample says whose they are. They came through a
 * hook, unless they say otherwise.
 */
const only =
  (make: (like: AppRequest, now: number) => AppRequest[]): Change =>
  (sample) => {
    inItsLanguage(sample);
    const [like] = sample.state.requests;
    const base: AppRequest = like ?? {
      id: "r",
      project: sample.settings.project ?? "",
      call: null,
      session: 1,
      agent: "claude-code",
      subagent: null,
      step: null,
      at: sample.now,
      where: "both",
      offers: [],
      state: "open",
      ended: null,
      kind: "tool",
      via: "approval",
      title: said("x", {}, ""),
      can: [],
      detail: tool(""),
    };
    // The steps are those of Lite's plan. In Pro the plan has the tasks themselves.
    const isTask = sample.settings.mode === "pro";
    sample.state.requests = make({ ...base, via: "approval" }, sample.now).map((request) => ({
      ...request,
      // As the host sends it: the first of the sample may be of another kind.
      kind: request.detail.kind,
      step: isTask && request.step !== null ? taskOf(request.step) : request.step,
    }));
  };

const LIMIT = (): QuestionDetail["questions"] => [
  {
    text: L("Where is the limit kept?", "한도는 어디에 저장할까요?"),
    header: null,
    several: false,
    options: [
      {
        label: L("With the expenses", "지출 파일과 함께"),
        about: L("One file, and a backup holds both", "파일이 하나라 백업도 하나"),
      },
      {
        label: L("In a file of its own", "따로 파일로"),
        about: L("Easier to share between folders", "폴더끼리 나눠 쓰기 쉬움"),
      },
    ],
  },
  {
    text: L("What does it count?", "무엇을 셀까요?"),
    header: null,
    several: false,
    options: [
      { label: L("Every expense", "모든 지출"), about: null },
      { label: L("Only this folder", "이 폴더만"), about: null },
    ],
  },
  {
    text: L("Which months should warn?", "어느 달에 알릴까요?"),
    header: null,
    several: true,
    options: [
      {
        label: L("This month", "이번 달"),
        about: L("After each expense", "지출을 넣을 때마다"),
      },
      {
        label: L("Last month", "지난달"),
        about: L("Once, when a month begins", "달이 바뀔 때 한 번"),
      },
      {
        label: L("All earlier months", "그 전의 모든 달"),
        about: L("In the report only", "보고서에서만"),
      },
    ],
  },
];

export const questions: Change = only((like, now) => [
  {
    ...like,
    id: "r-limit",
    kind: "question",
    step: "a3",
    at: now - MINUTE,
    offers: [],
    title: said(
      "ask.title.questions",
      { question: LIMIT()[0]?.text ?? "", count: 2 },
      "Where is the limit kept? and 2 more",
    ),
    can: ["answer"],
    detail: { kind: "question", questions: LIMIT(), why: null },
  },
]);

/** The text of the draft of a mode, as an agent writes it. */
const planText = (mode: "lite" | "pro") => {
  const list = (head: string, rows: string[], sign: string) =>
    `## ${head}\n\n${rows.map((row, i) => `${sign || `${i + 1}.`} ${row}`).join("\n")}\n`;
  return mode === "lite"
    ? [
        list(
          L("Read receipts", "영수증 읽기"),
          [
            L("Find the line with the total", "합계가 있는 줄을 찾는다"),
            L(
              "Take the date from the receipt, not from the photo",
              "날짜는 사진이 아니라 영수증에서 읽는다",
            ),
            L("Ask when two amounts are possible", "금액이 둘로 읽히면 묻는다"),
            L("Add the expense with the photo beside it", "사진과 함께 지출을 넣는다"),
          ],
          "",
        ),
        list(
          L("Checks", "검사"),
          [
            L("Twenty receipts with known amounts", "금액을 아는 영수증 20장"),
            L("A blurred photo says so", "흐린 사진은 흐리다고 알린다"),
            L("A receipt that was folded", "접혔던 영수증"),
          ],
          "",
        ),
        list(
          L("Not part of it", "하지 않는 것"),
          [L("Other currencies", "다른 나라 돈"), L("Photos from mail", "메일로 받은 사진")],
          "-",
        ),
      ].join("\n")
    : [
        list(
          L("Monthly limits", "월 예산 한도"),
          [
            L("Read the limit of a category from the settings", "설정에서 분류별 한도를 읽는다"),
            L(
              "Add up the expenses of the month in local time",
              "그 달의 지출을 현지 시간으로 더한다",
            ),
            L("Warn when an expense goes over the limit", "지출이 한도를 넘으면 알린다"),
          ],
          "",
        ),
        list(
          L("Checks", "검사"),
          [
            L("The last day of a month in two time zones", "두 시간대에서 월말 확인"),
            L("A category without a limit", "한도가 없는 분류"),
            L("A limit that changes in the middle of a month", "달 중간에 바뀐 한도"),
          ],
          "",
        ),
        list(
          L("Not part of it", "하지 않는 것"),
          [L("Limits per week", "주 단위 한도"), L("Mails", "메일 알림")],
          "-",
        ),
      ].join("\n");
};

const written = (text: string): PlanDetail => ({
  kind: "plan",
  plan: null,
  text,
  steps: 0,
  size: 0,
  agents: ["claude-code"],
  keeps: [],
});

export const planAsText = (mode: "lite" | "pro"): Change =>
  only((like, now) => [
    {
      ...like,
      id: "r-text",
      kind: "plan",
      step: null,
      at: now,
      offers: [],
      title: said("ask.title.planOnly", {}, "A plan"),
      can: ["allow", "deny"],
      detail: written(planText(mode)),
    },
  ]);

export const inCursor: Change = only((like, now) => [
  {
    ...like,
    id: "r-cursor",
    agent: "cursor",
    step: "d1",
    at: now - MINUTE,
    offers: [],
    title: said("x", {}, L("Delete the build folder?", "빌드 폴더를 지울까요?")),
    can: ["deny", "pass"],
    detail: {
      ...tool("rm -rf dist"),
      changes: said(
        "approval.does.delete.folder",
        { path: "dist" },
        L("Deletes the folder dist", "dist 폴더 삭제"),
      ),
    },
  },
]);

export const inTerminal: Change = only((like, now) => [
  {
    ...like,
    id: "r-away",
    call: "codex/bench",
    agent: "codex",
    step: "c3",
    where: "terminal",
    at: now - MINUTE,
    offers: [],
    title: said("x", {}, L("Run the timing for five years?", "5년 치로 속도를 잴까요?")),
    can: [],
    detail: tool("npm run bench"),
  },
  {
    ...like,
    id: "r-ended",
    call: "claude-code/budget",
    agent: "claude-code",
    step: "ax",
    at: now - MINUTE,
    offers: [],
    title: said("x", {}, L("Run the tests?", "검사를 실행할까요?")),
    can: [],
    detail: tool("npm test"),
    state: "ended",
    ended: {
      at: now,
      how: "allowed",
      by: "terminal",
      text: said("ask.ended.allowedThere", { agent: "Claude Code" }, "Allowed in Claude Code"),
    },
  },
]);

/** The plan and the result stand in the sample; the title of the plan is that of the draft. */
export const thePlan: Change = (sample) => {
  inItsLanguage(sample);
  const plan = sample.plans["w-expense-cli"];
  if (plan) plan.title = L("Plan for 0.4", "0.4 버전 계획");
};

export const PREVIEW: Record<string, Canned> = {
  "coderun.preview": { result: { files: [], digest: "d-1" } },
};

const open = (view: View) => showAsks(view);
/** Presses the button of this name and goes on without a focus, as the drafts are drawn. */
const press = async ({ page }: View, english: string, other: string) => {
  const isOther = await page.evaluate(() => document.documentElement.lang === "ko");
  await page.getByRole("button", { name: isOther ? other : english, exact: true }).click();
};
const rest = async ({ page }: View) => {
  await page.mouse.move(400, 500);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
};

const deny = async (view: View) => {
  await press(view, "Deny", "거부");
  const field = view.page.getByRole("textbox");
  const isOther = (await field.getAttribute("aria-label")) !== "What should it do instead?";
  await field.fill(
    isOther
      ? "Node에 있는 기능으로 해 줘. 패키지는 추가하지 말고."
      : "Use what Node has already. No new package.",
  );
  // Where the button was stands another request now: the pointer is not on it in the draft.
  await view.page.mouse.move(700, 600);
};
const first = async (view: View) => {
  await view.page.locator(".asks").getByRole("radio").first().check();
  await rest(view);
};
const last = async (view: View) => {
  await first(view);
  await press(view, "Next", "다음");
  await view.page.locator(".asks").getByRole("radio").first().check();
  await press(view, "Next", "다음");
  for (const i of [0, 1]) await view.page.locator(".asks").getByRole("checkbox").nth(i).check();
  await rest(view);
};
const always = async (view: View) => {
  await view.page.locator(".asks-foot [aria-haspopup=menu]").press("Enter");
  await view.page.getByRole("menu").waitFor();
};
const pick = async (view: View) => {
  await view.page.locator("button.asks-row").click();
  await rest(view);
};
const away = async (view: View) => {
  await view.send({ type: "host", host: { state: "away" } });
  await view.page.locator(".asks-foot button:disabled").first().waitFor();
};

/** What a person does until the window looks as in the draft of this state. */
export const STEPS: Record<string, (view: View) => Promise<unknown>> = {
  deny,
  always,
  question: first,
  several: last,
  pick,
  two: pick,
  lost: away,
};
/** The requests of the states the sample does not have. */
export const REQUESTS: Record<string, (mode: "lite" | "pro") => Change> = {
  question: () => questions,
  several: () => questions,
  text: planAsText,
  cursor: () => inCursor,
  terminal: () => inTerminal,
};

const shot = (mode: "lite" | "pro", state: string, more: Partial<Shot>): Shot => ({
  name: `asks-${mode}-${state}`,
  draft: `${mode}:${state}`,
  piece: mode === "lite" ? ".side" : ".insp",
  of: ".page-side",
  before: (view) => open(view).then(() => STEPS[state]?.(view)),
  open: { change: REQUESTS[state]?.(mode) },
  ...more,
});
const lite = (state: string, more: Partial<Shot> = {}) => shot("lite", state, more);
const pro = (state: string, more: Partial<Shot> = {}) => shot("pro", state, more);
/** The menu stands over the window. */
const menu = { piece: ".menu", of: ".ui-menu" };

/** A request and a plan for which Claude Code suggests a permission mode (7.3 and 7.5). */
export const WITH_MODES = {
  ask: withModes(EDITS),
  text: all(planAsText("pro"), withModes(EDITS)),
} as const satisfies Record<string, Change>;

export const SHOTS: Shot[] = [
  lite("ask"),
  lite("pick"),
  lite("plan", { open: { change: thePlan } }),
  lite("apply", { open: { answers: PREVIEW } }),
  lite("small"),
  lite("deny"),
  lite("always", menu),
  ...["question", "several", "text", "cursor", "terminal", "lost"].map((state) => lite(state)),
  ...["ask", "two", "small", "deny"].map((state) => pro(state)),
  pro("always", menu),
  ...["question", "several", "text", "cursor", "terminal", "lost"].map((state) => pro(state)),
];
