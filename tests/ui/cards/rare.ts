// The rare requests (docs/inside.md section 10): one for which Claude Code suggests a permission mode, a
// long set of questions, and a plan that came without its text. All made up.
import type { AppRequest, QuestionDetail } from "../../../shared/app.ts";
import type { OpenOptions } from "../harness.ts";
import type { Language } from "../sample.ts";

type Change = NonNullable<OpenOptions["change"]>;

/** The mode of Claude Code in which edits are not asked for. */
export const EDITS = "acceptEdits";
/** The longest name of a mode that Claude Code has today. */
export const OTHER = "bypassPermissions";

/** What Claude Code suggests with each of its requests that wait for an allow. */
export const withModes =
  (...modes: string[]): Change =>
  ({ state }) => {
    for (const request of state.requests ?? [])
      if (request.agent === "claude-code" && request.can.includes("allow")) request.modes = modes;
  };

/** Changes the sample in several ways. */
export const all =
  (...changes: Change[]): Change =>
  (sample) =>
    changes.forEach((change) => change(sample));

/** The first request of the project on screen alone, as another one. */
const alone =
  (change: Partial<AppRequest>): Change =>
  (sample) => {
    const [like] = sample.state.requests ?? [];
    if (!like) throw new Error("The sample has no request");
    sample.state.requests = [
      {
        ...like,
        ...{ agent: "claude-code", via: "approval", where: "both", offers: [], modes: [] },
        ...change,
      },
    ];
  };

export const QUESTIONS = 12;
export const CHOICES = 9;

const LONG = {
  en: "Keep the column as it is and write the amount again in whole cents beside it, so that a file that was read before gives the same numbers",
  ko: "열은 그대로 두고 금액을 센트 단위 정수로 옆에 다시 적어, 전에 읽은 파일에서도 같은 숫자가 나오게 하기",
};

/** Each question has as many choices, one of them long. Every third question takes several. */
export const setOf = (language: Language): QuestionDetail["questions"] => {
  const korean = language === "ko";
  return Array.from({ length: QUESTIONS }, (_, i) => ({
    text: korean
      ? `${i + 1}번 은행 파일에서 금액은 어느 열에서 읽을까요?`
      : `Which column has the amount in the file of bank ${i + 1}?`,
    header: null,
    several: i % 3 === 2,
    options: Array.from({ length: CHOICES }, (_, place) => ({
      label:
        place === CHOICES - 1
          ? LONG[language]
          : korean
            ? `${place + 1}번째 열`
            : `Column ${place + 1}`,
      about:
        place % 2 === 1
          ? null
          : korean
            ? `첫 줄의 이름은 “금액 ${place + 1}”입니다.`
            : `Its first line says “Amount ${place + 1}”.`,
    })),
  }));
};

const asked = (language: Language, count: number): Change => {
  const questions = setOf(language).slice(0, count);
  const args = { question: questions[0]?.text ?? "", count: count - 1 };
  return alone({
    ...{ id: "r-many", kind: "question", can: ["answer"] },
    title: { code: count > 1 ? "ask.title.questions" : "ask.title.question", args, text: "" },
    detail: { kind: "question", questions, why: null },
  });
};
export const manyQuestions = (language: Language = "en"): Change => asked(language, QUESTIONS);
/** One question alone with as many choices: a press on one is the answer. */
export const oneOfMany = (language: Language = "en"): Change => asked(language, 1);

/** A long message, with marks as an agent writes them. */
export const messageOf = (language: Language): string =>
  language === "ko"
    ? [
        "계획 파일을 쓰지 못했습니다. 하려던 일은 다음과 같습니다.",
        ...Array.from(
          { length: 14 },
          (_, i) =>
            `${i + 1}. \`src/io/bank-${i + 1}.mjs\`에서 금액 열을 읽고, 월말이 두 시간대에서 같은 날인지 확인합니다.`,
        ),
        "시작해도 될까요?",
      ].join("\n\n")
    : [
        "I could not write the plan file. This is what I was about to do.",
        ...Array.from(
          { length: 14 },
          (_, i) =>
            `${i + 1}. Read the column of the amount in \`src/io/bank-${i + 1}.mjs\` and check that the end of a month is the same day in two time zones.`,
        ),
        "May I start?",
      ].join("\n\n");

/** A plan request with neither a plan nor its text, and what the record has of its agent. */
export const planWithout = (lastMessage: string | null): Change =>
  alone({
    ...{ id: "r-untold", kind: "plan", can: ["allow", "deny"], step: null },
    title: { code: "ask.title.planOnly", args: {}, text: "A plan" },
    detail: {
      ...{ kind: "plan", plan: null, text: null, steps: 0, size: 0 },
      ...{ agents: ["claude-code"], keeps: [], lastMessage },
    },
  });
