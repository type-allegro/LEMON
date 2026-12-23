// The one running rule of every count (docs/extension.md sections 6.3 and 6.7, N4-P2-7): the
// status bar, its tooltip, the list's headings and the revert page read a session's state with it.
import { describe, expect, it } from "vitest";
import type { Session } from "./journal";
import { isRunning, runState } from "./running";

type Shape = Pick<Session, "state" | "process" | "now">;

const session = (state: Session["state"], over: Partial<Shape> = {}): Shape => ({
  state,
  process: null,
  now: null,
  ...over,
});
const process = (state: NonNullable<Session["process"]>["state"]) =>
  ({ state }) as NonNullable<Session["process"]>;
const now = (activity: NonNullable<Session["now"]>["activity"]) =>
  ({ activity }) as NonNullable<Session["now"]>;

describe("the running rule", () => {
  it("counts a running session, and one that waits for the person", () => {
    expect(runState(session("running"))).toBe("running");
    expect(runState(session("running", { process: process("waiting") }))).toBe("running");
    expect(runState(session("idle", { now: now("approval") }))).toBe("running");
    expect(runState(session("idle", { now: now("question") }))).toBe("running");
    // The list's pending count says the same as the record.
    expect(isRunning(session("idle"), 1)).toBe(true);
  });

  it("does not count an idle, done, paused, failed or ended session", () => {
    expect(runState(session("idle"))).toBe("idle");
    expect(runState(session("idle", { now: now("idle") }))).toBe("idle");
    expect(runState(session("running", { process: process("idle") }))).toBe("idle");
    expect(runState(session("paused"))).toBe("paused");
    expect(runState(session("running", { process: process("pausing") }))).toBe("paused");
    expect(runState(session("running", { process: process("failed") }))).toBe("failed");
    expect(runState(session("ended"))).toBe("ended");
    expect(runState(session("running", { process: process("interrupted") }))).toBe("ended");
    for (const state of ["idle", "paused", "ended"] as const)
      expect(isRunning(session(state)), state).toBe(false);
  });

  it("does not count a failed or ended session as running for a request it left behind", () => {
    expect(runState(session("ended", { now: now("approval") }), 1)).toBe("ended");
    expect(runState(session("running", { process: process("failed") }), 1)).toBe("failed");
  });
});
