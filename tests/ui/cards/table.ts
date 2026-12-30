// Every kind of card in every state a person can bring it to, for the tests and for the pictures that
// lie beside those of the reference. The requests are those of the sample and of tests/ui/asks/.
import type { ToolDetail } from "../../../shared/app.ts";
import type { OpenOptions, View } from "../harness.ts";
import { card as cardOf, openCard } from "./open.ts";
import {
  asideAway,
  asideBoth,
  asideWords,
  codexSecret,
  dangerous,
  oneQuestion,
  resultBlocked,
} from "../asks/states.ts";
import { inCursor, inTerminal, planAsText, PREVIEW, questions } from "../asks/table.ts";

type Change = NonNullable<OpenOptions["change"]>;
/** The first request of the sample alone, with other things in it. */
const tool =
  (change: Partial<ToolDetail>): Change =>
  (sample) => {
    const [first] = sample.state.requests;
    if (first?.detail.kind !== "tool") return;
    Object.assign(first.detail, { command: null, connects: null, undo: null, ...change });
    sample.state.requests = [first];
  };
export const editing = tool({
  what: "edit",
  name: "Edit",
  files: [
    { path: "src/dates.mjs", added: 3, removed: 1 },
    { path: "test/dates.test.mjs", added: 2, removed: 0 },
  ],
  diff: [
    "--- a/src/dates.mjs",
    "+++ b/src/dates.mjs",
    "@@ -4,3 +4,5 @@",
    " export function monthOf(date) {",
    "-  return date.toISOString().slice(0, 7);",
    "+  const year = date.getFullYear();",
    '+  const month = String(date.getMonth() + 1).padStart(2, "0");',
    "+  return `${year}-${month}`;",
    " }",
  ].join("\n"),
});
export const ofServer = tool({
  what: "tool",
  name: "mcp__bank__statements",
  files: [],
  diff: null,
  input: { account: "expenses", months: ["2026-03", "2026-04"], limit: 50 },
});

/** The three widths of the reference, and the forms a screen asks for: SPEC.md 8.3 and chapter 12. */
export type Screen =
  "canvas" | "wide" | "timeline" | "one" | "bare" | "low" | "tight-low" | "tight-lowest";

export interface State {
  name: string;
  /** The moment of the sample. */
  view: string;
  open?: OpenOptions | ((mode: "lite" | "pro") => OpenOptions);
  /** What a person does until the card looks so. */
  before?: (view: View) => Promise<unknown>;
  /** Where the state is not the same on every screen. */
  screens?: Screen[];
  /** The screen has the pages that show more of a request. */
  ways?: boolean;
}

export const MODES = {
  canvas: "lite",
  wide: "lite",
  one: "lite",
  timeline: "pro",
  bare: "pro",
  low: "pro",
  "tight-low": "pro",
  "tight-lowest": "pro",
} as const;
/** The window of the reference in which the sheet and the low cards stand. */
const NARROW = { width: 424, height: 900 };
const isNarrow = (screen: Screen) => screen === "one" || screen === "low";

/** What the harness opens for a state on a screen. */
export const openOf = (state: State, screen: Screen): OpenOptions & { hash: string } => {
  const mode = MODES[screen];
  const { open = {}, view, ways = false } = state;
  return {
    ...(typeof open === "function" ? open(mode) : open),
    address: `${mode}:${view}`,
    ...(isNarrow(screen) && { size: NARROW }),
    hash: `#${[
      ...(screen === "canvas" || screen === "timeline" ? [] : [screen]),
      // The low card is only drawn where a page has the rest of the request.
      ...(ways || screen === "low" ? ["ways"] : []),
    ].join(",")}`,
  };
};

const card = ({ page }: View) => cardOf(page);
const VERSIONS = "run-csv:src/io/csv.mjs";
const press = (name: RegExp) => async (view: View) => {
  await card(view).getByRole("button", { name }).click();
};
const isKorean = ({ page }: View) => page.evaluate(() => document.documentElement.lang === "ko");
const write = (english: string, korean: string) => async (view: View) => {
  await card(view)
    .getByRole("textbox")
    .fill((await isKorean(view)) ? korean : english);
};
const inTurn =
  (...steps: ((view: View) => Promise<unknown>)[]) =>
  async (view: View) => {
    for (const step of steps) await step(view);
  };
const deny = press(/^(Deny|거부)$/);
const reason = write(
  "Use what Node has already. No new package.",
  "Node에 있는 기능으로 해 줘. 패키지는 추가하지 말고.",
);
const versions = (view: View) => openCard(view, VERSIONS);
const own = press(/^(Neither, write my own|둘 다 아님, 직접 적기)$/);

export const STATES: State[] = [
  { name: "allow", view: "ask" },
  { name: "allow-ways", view: "ask", ways: true },
  { name: "always", view: "ask", before: press(/^(Always|항상)$/) },
  { name: "deny", view: "ask", before: inTurn(deny, reason) },
  { name: "danger", view: "ask", open: { change: dangerous } },
  {
    name: "danger-deny",
    view: "ask",
    open: { change: dangerous },
    before: inTurn(press(/^(Deny and send reason|거부하고 이유 전하기)$/), reason),
  },
  { name: "edit", view: "ask", open: { change: editing } },
  { name: "server", view: "ask", open: { change: ofServer } },
  {
    name: "question",
    view: "pick",
    open: { change: oneQuestion },
    before: (v) => openCard(v, "r-date"),
  },
  { name: "questions", view: "ask", open: { change: questions } },
  {
    name: "questions-last",
    view: "ask",
    open: { change: questions },
    before: async (view) => {
      for (const _ of [0, 1]) {
        await card(view).getByRole("radio").first().check();
        await press(/^(Next|다음)$/)(view);
      }
      for (const i of [0, 1]) await card(view).getByRole("checkbox").nth(i).check();
    },
  },
  { name: "question-words", view: "ask", open: { change: asideWords } },
  { name: "question-two", view: "ask", open: { change: asideBoth } },
  { name: "question-secret", view: "ask", open: { change: codexSecret } },
  { name: "pick", view: "pick", before: versions },
  { name: "pick-ways", view: "pick", before: versions, ways: true },
  {
    name: "pick-own",
    view: "pick",
    before: inTurn(
      versions,
      own,
      write("Read both, and warn when it is not clear.", "둘 다 읽고, 확실하지 않으면 알려 줘."),
    ),
  },
  { name: "plan", view: "plan" },
  {
    name: "plan-return",
    view: "plan",
    before: inTurn(
      press(/^(Send back with a reason|이유를 적어 수정 요청)/),
      write("Leave the web page for later.", "웹 화면은 나중으로 미뤄 줘."),
    ),
  },
  { name: "plan-text", view: "plan", open: (mode) => ({ change: planAsText(mode) }) },
  { name: "apply", view: "apply", open: { answers: PREVIEW } },
  { name: "apply-ways", view: "apply", open: { answers: PREVIEW }, ways: true },
  { name: "apply-blocked", view: "ask", open: { change: resultBlocked } },
  { name: "cursor", view: "ask", open: { change: inCursor } },
  { name: "elsewhere", view: "ask", open: { change: inTerminal } },
  { name: "codex-asks", view: "ask", open: { change: asideAway } },
  {
    name: "refused",
    view: "ask",
    open: { answers: { "approval.decide": { error: { message: "It was answered already." } } } },
    before: async (view) => {
      await view.page.waitForTimeout(500);
      await press(/^(Allow once|이번만 허용)/)(view);
      await card(view).getByRole("alert").waitFor();
    },
  },
  {
    name: "away",
    view: "ask",
    before: async (view) => {
      await view.send({ type: "host", host: { state: "away" } });
      await view.page.locator(".cd-answers button:disabled").first().waitFor();
    },
  },
];
export const SCREENS: Screen[] = ["canvas", "wide", "timeline"];
export const FORMS: Screen[] = ["one", "bare", "low", "tight-low", "tight-lowest"];
