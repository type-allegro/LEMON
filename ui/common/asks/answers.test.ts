// What the person gave as an answer and what of it goes to the host (docs/desktop.md 7.4, 10.4).
import { beforeEach, describe, expect, it } from "vitest";
import type { QuestionDetail } from "../../../shared/app.ts";
import { useDecisions } from "../../state/decide.ts";
import { request } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import {
  answerOf,
  firstOpen,
  forgetGone,
  givenTo,
  keep,
  keepChoice,
  keepPlace,
  keepWords,
  placeIn,
} from "./answers.ts";

const question = (text: string, labels: string[], several = false) => ({
  text,
  header: null,
  several,
  options: labels.map((label) => ({ label, about: null })),
});
const detail = (...questions: QuestionDetail["questions"]): QuestionDetail => ({
  kind: "question",
  questions,
  why: null,
});
const where = question("Where?", ["Here", "There"]);
const months = question("Which?", ["This", "Last", "Earlier"], true);

beforeEach(() => useView.setState(useView.getInitialState(), true));

describe("the answers to a question", () => {
  it("are the label of the choice, the labels in their order, or the words", () => {
    const both = detail(where, months);
    keepChoice("r", where, 1);
    keepChoice("r", months, 2);
    keepChoice("r", months, 0);
    expect(answerOf(request("r", { via: "approval" }), both)).toEqual({
      method: "approval.decide",
      params: {
        approval: "r",
        decision: "allow",
        answers: { "Where?": "There", "Which?": ["This", "Earlier"] },
      },
    });
    keepWords("r", where, "  In the cloud \n");
    expect(answerOf(request("r", { via: "approval" }), both)?.params).toMatchObject({
      answers: { "Where?": "In the cloud" },
    });
  });

  it("have the person's words beside several choices", () => {
    keepChoice("r", months, 1);
    keepWords("r", months, "and May");
    expect(givenTo("r", months)).toEqual({
      chosen: [1],
      words: "and May",
      value: ["Last", "and May"],
    });
  });

  it("take one of one: words leave the choice, a choice keeps the words but does not send them", () => {
    keepChoice("r", where, 0);
    keepWords("r", where, "Else");
    expect(givenTo("r", where)).toEqual({ chosen: [], words: "Else", value: "Else" });
    keepChoice("r", where, 1);
    expect(givenTo("r", where)).toEqual({ chosen: [1], words: "Else", value: "There" });
  });

  it("take a second press on one of several back", () => {
    keepChoice("r", months, 1);
    keepChoice("r", months, 1);
    expect(givenTo("r", months).value).toBeNull();
  });

  it("are not sent before there is one for each", () => {
    const both = detail(where, months);
    expect(firstOpen("r", both)).toBe(0);
    keepChoice("r", where, 1);
    keepWords("r", months, "   ");
    expect(firstOpen("r", both)).toBe(1);
    expect(answerOf(request("r", { via: "approval" }), both)).toBeNull();
  });

  it("go to `question.answer` for a question of LEMON's own tools, a choice by its place", () => {
    const asked = request("q", { via: "question" });
    keepChoice("q", where, 1);
    expect(answerOf(asked, detail(where))).toEqual({
      method: "question.answer",
      params: { question: "q", option: 1 },
    });
    keepWords("q", where, "Both");
    expect(answerOf(asked, detail(where))?.params).toEqual({ question: "q", answer: "Both" });
  });
});

describe("the questions an agent asks while it goes on working", () => {
  const color = question("Which color?", ["Red", "Blue"]);
  const name = question("Which name?", []);
  const size = question("Which size?", []);
  const asked = request("q", { via: "question", goesOn: true });

  it("go together, each answer by the words of its question", () => {
    keepChoice("q", color, 1);
    keepWords("q", name, " lemon tree\n");
    expect(answerOf(asked, detail(color, name))).toEqual({
      method: "question.answer",
      params: { question: "q", answers: { "Which color?": "Blue", "Which name?": "lemon tree" } },
    });
  });

  it("are one answer when one of them is left", () => {
    keepWords("q", name, "lemon tree");
    expect(answerOf(asked, detail(name))?.params).toEqual({ question: "q", answer: "lemon tree" });
    keepChoice("q", color, 0);
    expect(answerOf(asked, detail(color))?.params).toEqual({ question: "q", option: 0 });
  });

  it("keep their own words when another one is answered in the terminal", () => {
    keepWords("q", color, "Green");
    keepWords("q", name, "lemon tree");
    expect(firstOpen("q", detail(name, size))).toBe(1);
    expect(givenTo("q", name).words).toBe("lemon tree");
    expect(givenTo("q", size).words).toBe("");
  });

  it("stay on the card when one before them goes, and the next one comes when they go", () => {
    const all = detail(color, name, size);
    const place = () => useView.getState().typed["place:q"] ?? "";
    expect(placeIn(all, place())).toBe(0);
    keepPlace("q", all, 1);
    expect(placeIn(all, place())).toBe(1);
    expect(placeIn(detail(name, size), place())).toBe(0);
    expect(placeIn(detail(color, size), place())).toBe(1);
    expect(placeIn(detail(color), place())).toBe(0);
  });

  it("have one answer when two have the same words, and both can be reached", () => {
    const twice = detail(name, name);
    keepWords("q", name, "lemon tree");
    keepPlace("q", twice, 1);
    expect(placeIn(twice, useView.getState().typed["place:q"] ?? "")).toBe(1);
    expect(answerOf(asked, twice)?.params).toEqual({
      question: "q",
      answers: { "Which name?": "lemon tree" },
    });
  });
});

describe("what was typed", () => {
  it("stays while its request is there and goes with it", () => {
    keep("reason", "a", "No");
    keep("reason", "a:b", "Yes");
    keepWords("b", where, "Else");
    useView.getState().type("another field", "stays");
    forgetGone(["a:b"]);
    expect(useView.getState().typed).toEqual({ "reason:a:b": "Yes", "another field": "stays" });
  });

  it("goes with its request together with what was decided", () => {
    const done = { state: "done", problem: null } as const;
    forgetGone(["run", "run:src/a.ts", "b"]);
    useDecisions.setState(
      { run: done, "run:recheck:0": done, "run:src/a.ts": done, b: done, "rule:7": done },
      true,
    );
    forgetGone(["run:src/a.ts", "b"]);
    expect(Object.keys(useDecisions.getState())).toEqual(["run:src/a.ts", "b", "rule:7"]);
    forgetGone([]);
    expect(Object.keys(useDecisions.getState())).toEqual(["rule:7"]);
  });

  it("opens the request it belongs to, so no other takes its place", () => {
    keep("reason", "a", "No");
    expect(useView.getState().request).toBe("a");
  });
});
