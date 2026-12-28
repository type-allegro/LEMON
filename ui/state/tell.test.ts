import { beforeEach, describe, expect, it, vi } from "vitest";
import { useData } from "./data.ts";
import { useShell } from "./shell.ts";
import { startTelling } from "./tell.ts";
import { plan, request, step } from "./testing.ts";

const said: string[] = [];
let stop = () => {};

beforeEach(() => {
  stop();
  said.length = 0;
  useData.setState(useData.getInitialState(), true);
  useShell.setState(useShell.getInitialState(), true);
  vi.useFakeTimers();
  stop = startTelling((sentence) => said.push(sentence));
});

const put = (change: Partial<ReturnType<typeof useData.getState>>) =>
  useData.setState({ state: "ready", ...change });
const steps = (state: "doing" | "done") => ({
  one: plan("p", [step("a", { name: "Read the dates", state }), step("b", { state: "done" })]),
});

describe("what a screen reader is told", () => {
  it("is nothing of what was there already", () => {
    put({ requests: [request("r")], plans: steps("doing") });
    expect(said).toEqual([]);
  });

  it("is each new request, each answer and each finished step, once", () => {
    put({ requests: [], plans: steps("doing") });
    put({ requests: [request("Install it?")] });
    put({ requests: [request("Install it?")] });
    expect(said).toEqual(["Codex asks: Install it?"]);
    const text = { code: "x", args: {}, text: "Allowed here" };
    put({
      requests: [
        request("Install it?", {
          state: "ended",
          ended: { at: 2, how: "allowed", by: "window", text },
        }),
      ],
    });
    put({ plans: steps("done") });
    put({ plans: steps("done") });
    expect(said).toEqual([
      "Codex asks: Install it?",
      "Allowed here: Install it?",
      "Finished: Read the dates",
      "The plan is finished: p",
    ]);
  });

  it("is each of two steps with one name, and nothing of a plan that has more to do", () => {
    const two = (state: "doing" | "done") => ({
      one: plan("p", [
        step("a", { name: "Test", state }),
        step("b", { name: "Test", state }),
        step("c"),
      ]),
    });
    const about: string[] = [];
    stop();
    stop = startTelling((sentence, of) => about.push(`${sentence}, ${of}`));
    put({ plans: two("doing") });
    put({ plans: two("done") });
    expect(about).toEqual(["Finished: Test, a", "Finished: Test, b"]);
  });

  it("is that the host is back, and not that it is there from the start", () => {
    useShell.setState({ host: { state: "starting" } });
    useShell.setState({ host: { state: "ready", version: "1.0.0" } });
    expect(said).toEqual([]);
    useShell.setState({ host: { state: "away" } });
    useShell.setState({ host: { state: "ready", version: "1.0.0" } });
    expect(said).toEqual(["Connected again"]);
  });

  it("is not the plan of a project that comes on screen", () => {
    put({ plans: {} });
    put({ plans: steps("done") });
    put({ plans: { ...steps("done"), two: plan("q", [step("z", { state: "done" })]) } });
    expect(said).toEqual([]);
  });
});
