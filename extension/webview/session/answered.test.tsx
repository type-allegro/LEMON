// @vitest-environment jsdom
// A question the person answered in the timeline (docs/extension.md sections 6.4, 9.4 and 10.3):
// one row says what was asked and what they answered, and the agent's tool call says it no second
// time.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EventDetail, JournalEvent } from "../../src/shared/journal";
import type { Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const CALL = 60;
const ANSWER = 61;
const QUESTION = "Which store should the session use?";
const LONG = `Keep the old file. ${"The import still reads it. ".repeat(12)}Rename it after that.`;

/** The live window after `ask_decision` was called, and answered when `reply` is given. */
function asked(reply: Partial<Extract<EventDetail, { kind: "approval" }>> | null, tool = {}) {
  const state = structuredClone(windowFixture());
  const selected = state.selected!;
  const at = selected.session.started + 366_000;
  const newest = selected.steps.at(-1)!;
  const base = { ...selected.events[1]!, episode: newest.episode, at, call: null };
  selected.events.push({
    ...base,
    id: CALL,
    seq: CALL,
    kind: "tool",
    call: "toolu_ask",
    step: newest.id,
    detail: {
      kind: "tool",
      name: "mcp__lemon__ask_decision",
      input: { question: QUESTION },
      failed: false,
      declined: false,
      ...tool,
    },
    summary: "Used mcp__lemon__ask_decision",
    summaryCode: null,
  } as JournalEvent);
  if (!reply) return state;
  const cut = (text: string) => (text.length > 140 ? `${text.slice(0, 139)}…` : text);
  const [code, args, text] =
    typeof reply.answer === "string"
      ? [
          "steps.fact.answered",
          { question: QUESTION, answer: cut(reply.answer) },
          `You answered "${QUESTION}": ${cut(reply.answer)}`,
        ]
      : reply.secret
        ? [
            "steps.fact.answeredSecret",
            { question: QUESTION },
            `You answered "${QUESTION}" (secret)`,
          ]
        : [
            "steps.fact.leftToAgent",
            { question: QUESTION },
            `You let the agent decide: ${QUESTION}`,
          ];
  const coded = {
    code: code as string,
    args: args as Record<string, string>,
    text: text as string,
  };
  selected.events.push({
    ...base,
    id: ANSWER,
    seq: ANSWER,
    at: at + 9000,
    actor: "person",
    kind: "approval",
    step: ANSWER,
    detail: {
      kind: "approval",
      approval: "q-9",
      phase: "decided",
      decision: null,
      question: QUESTION,
      answer: null,
      ...reply,
    },
    summary: coded.text,
    summaryCode: coded,
  } as JournalEvent);
  selected.steps.push({
    ...newest,
    id: ANSWER,
    at: at + 9000,
    kind: "progress",
    provenance: "fact",
    source: "event",
    text: coded.text,
    textCode: coded,
    items: [],
    events: [ANSWER],
  } as Step);
  return state;
}

const words = () =>
  [...document.querySelectorAll(".session-timeline .lm-steps > li .lm-step-text")].map(
    (row) => row.textContent,
  );
/** What a person sees of the timeline: a fold that only repeats its row is out of sight. */
const seen = () => {
  const page = document.querySelector(".session-timeline")!.cloneNode(true) as HTMLElement;
  for (const details of page.querySelectorAll(".session-step-details[data-said]"))
    details.parentElement!.querySelector(".lm-step-events")?.remove();
  for (const fold of page.querySelectorAll(".session-raw[data-said]")) fold.remove();
  return page.textContent;
};

describe("section 10.3: what the person answered stands in the timeline", () => {
  it.each([
    [
      "an answer",
      { answer: "Redis" },
      `You answered "${QUESTION}": Redis`,
      `"${QUESTION}" 질문에 직접 답함: Redis`,
    ],
    [
      "a secret one",
      { answer: null, secret: true },
      `You answered "${QUESTION}" (secret)`,
      `"${QUESTION}" 질문에 직접 답함 (비밀 답변)`,
    ],
    [
      "a question left to the agent",
      { answer: null },
      `You let the agent decide: ${QUESTION}`,
      `에이전트가 정하게 둔 질문: ${QUESTION}`,
    ],
  ])("%s is one row, and the tool call none beside it", (_name, reply, english, korean) => {
    const view = mountSession(asked(reply));
    expect(words().filter((text) => text === english)).toHaveLength(1);
    expect(seen()).not.toContain("ask_decision");
    view.language("ko");
    expect(words().filter((text) => text === korean)).toHaveLength(1);
    expect(seen()).not.toContain("ask_decision");
    view.language("en");
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const row = (id: number) =>
      document.querySelector(`.session-timeline [data-event-id="${id}"]`)?.textContent;
    expect(row(CALL)).toContain("Used mcp__lemon__ask_decision");
    expect(row(ANSWER)).toContain(english);
  });

  it("a long answer is cut in the row, whose fold has it whole", () => {
    mountSession(asked({ answer: LONG }));
    expect(words().some((text) => text?.endsWith("…"))).toBe(true);
    expect(seen()).toContain(LONG);
  });

  it.each(["mcp__lemon__ask_decision", "lemon/ask_decision", "MCP:ask_decision"])(
    "%s has no row while its question waits: the card asks it",
    (name) => {
      mountSession(asked(null, { name }));
      expect(seen()).not.toContain("ask_decision");
    },
  );

  it("a call that failed asked nobody and keeps its place", () => {
    mountSession(asked(null, { failed: true }));
    expect(seen()).toContain("ask_decision");
  });
});
