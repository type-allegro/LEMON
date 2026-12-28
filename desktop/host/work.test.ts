import { describe, expect, it } from "vitest";
import { HostError } from "./client.ts";
import { countWork, workOf, type Ask } from "./work.ts";

type Answers = Record<string, unknown>;

/** A host that gives these answers and does not know the other methods. */
const host = (answers: Answers): Ask =>
  (async (method: string, params: Record<string, unknown>) => {
    const answer = answers[method];
    if (answer === undefined) throw new HostError("unsupported", "Unknown method", true);
    return typeof answer === "function" ? answer(params) : answer;
  }) as Ask;

const session = (state: string, more = {}) => ({
  control: "driven",
  process: { state },
  run: null,
  ...more,
});

describe("the work that runs", () => {
  it("is what the host says", async () => {
    expect(await workOf(host({ "app.state": { seq: 1, running: 3 } }))).toBe(3);
    expect(await workOf(host({ "app.state": { seq: 1, running: 0 } }))).toBe(0);
  });

  it("is counted when the host does not say it: agents, and Runs once each", async () => {
    const ask = host({
      "app.state": { seq: 1 },
      "session.list": {
        sessions: [
          session("running"),
          session("idle"),
          session("ended"),
          session("interrupted"),
          session("running", { run: "r-1" }),
          session("running", { control: null }),
          { control: "driven", process: null, run: null },
        ],
      },
      "journal.workspaces": { workspaces: [{ id: "a" }, { id: "b" }] },
      "coderun.list": ({ workspace }: { workspace: string }) => ({
        runs: workspace === "a" ? [{ state: "running" }, { state: "approved" }] : [],
      }),
    });
    expect(await workOf(ask)).toBe(3);
  });

  it("is none on a host that knows no such work", async () => {
    expect(await workOf(host({}))).toBe(0);
  });

  it("is not told as none when the host does not answer", async () => {
    const silent = (async () => {
      throw new HostError("internal", "late");
    }) as Ask;
    await expect(countWork(silent)).rejects.toThrow("late");
  });
});
