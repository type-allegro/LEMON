// States of a request that no draft shows. All made up.
import type { ApplyDetail, AppRequest, QuestionDetail, ToolDetail } from "../../../shared/app.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { OpenOptions } from "../harness.ts";

type Change = NonNullable<OpenOptions["change"]>;
const said = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });

const result: ApplyDetail = {
  kind: "apply",
  run: "run-1",
  files: [{ path: "a.mjs", added: 1, removed: 0, reason: null }],
  checks: null,
  changed: false,
  blocked: null,
  shared: null,
};
const resultOf = (like: AppRequest, change: Partial<AppRequest>): AppRequest => ({
  ...like,
  id: "r-result",
  kind: "apply",
  via: "run",
  can: ["allow", "later"],
  offers: [],
  detail: result,
  ...change,
});

/** The first request of the sample is changed, or gets another beside it. */
const withFirst =
  (make: (first: AppRequest, now: number) => AppRequest[]): Change =>
  (sample) => {
    const [first, ...others] = sample.state.requests;
    if (first) sample.state.requests = [...make(first, sample.now), ...others];
  };

/** A question of LEMON's own tools stands in the place of the second request. */
export const oneQuestion: Change = (sample) => {
  const [first, second] = sample.state.requests;
  if (!first || second?.detail.kind !== "conflict") return;
  const text = second.title.text;
  const options = second.detail.sides.map(({ answer, says }) => ({
    label: answer ?? "",
    about: says,
  }));
  const { agents: _all, ...like } = second;
  sample.state.requests = [
    first,
    {
      ...like,
      id: "r-date",
      kind: "question",
      via: "question",
      detail: {
        kind: "question",
        questions: [{ text, header: null, options, several: false }],
        why: null,
      },
    },
  ];
};

/** What agents write has marks of code. Each request alone: a tool, a question and two versions. */
export const withCode: Record<string, Change> = {
  tool: withFirst((first) => {
    if (first.detail.kind === "tool") first.detail.reason = "Then I run `npm test` for *all*.";
    return [first];
  }),
  question: (sample) => {
    const options = [{ label: "Use `--json`", about: "As `git log` does" }];
    const text = "How should `report` print?";
    asked([{ text, header: null, options, several: false }], { goesOn: true })(sample);
    sample.state.requests.length = 1;
  },
  versions: (sample) => {
    sample.state.requests = sample.state.requests.filter(({ detail }) => {
      if (detail.kind !== "conflict") return false;
      for (const side of detail.sides) side.says = "Reads `05/03` with the day first";
      return true;
    });
  },
};

const COLOR: QuestionDetail["questions"][number] = {
  text: "Which color should the marks of a month over its limit have?",
  header: null,
  options: ["Red", "Orange"].map((label) => ({ label, about: null })),
  several: false,
};
const NAME = {
  ...COLOR,
  text: "What should the report of all months together be called?",
  options: [],
};

/** Questions of Codex (section 7.4), before the others. */
const asked = (questions: QuestionDetail["questions"], change: Partial<AppRequest>): Change =>
  withFirst((first) => [
    {
      ...first,
      id: "r-aside",
      agent: "codex",
      kind: "question",
      via: "question",
      at: first.at - 60_000,
      title: said("x", {}, questions[0]?.text ?? ""),
      can: ["answer"],
      offers: [],
      detail: { kind: "question", questions, why: null },
      ...change,
    },
    first,
  ]);
/** Those it goes on working without an answer to. */
const aside = (questions: QuestionDetail["questions"], change: Partial<AppRequest> = {}): Change =>
  asked(questions, { goesOn: true, ...change });
export const asideChoices = aside([COLOR]);
export const asideWords = aside([NAME]);
export const asideBoth = aside([COLOR, NAME]);
export const asideAway = aside([NAME], { where: "terminal", can: [] });

const KEY = { ...NAME, text: "Which key may the report be sent with?", secret: true };
/** Questions Codex waits for, together. The second answer is a secret. */
export const codexWaits = asked([COLOR, KEY], { where: "both" });
export const codexSecret = asked([KEY], { where: "window" });

export const resultToo = withFirst((first, now) => [first, resultOf(first, { at: now })]);
export const resultFirst = withFirst((first) => [resultOf(first, {})]);
export const resultBlocked = withFirst((first) => [
  resultOf(first, {
    can: ["later"],
    detail: {
      ...result,
      checks: said("ask.checks.failed", { command: "npm test" }, "npm test failed"),
      blocked: said("x", {}, "The folder has changed since."),
      shared: ["src/csv.mjs", "src/dates.mjs"],
    },
  }),
]);
export const dangerous = withFirst((first) => {
  if (first.detail.kind !== "tool") return [first];
  const text = said("x", {}, "Overwrites what others pushed");
  const detail: ToolDetail = {
    ...first.detail,
    command: "git push --force",
    risk: [
      {
        id: "force",
        kind: "force",
        severity: "danger",
        text,
        event: null,
        approval: null,
        path: null,
        command: null,
        at: first.at,
      },
    ],
  };
  return [{ ...first, detail }];
});
