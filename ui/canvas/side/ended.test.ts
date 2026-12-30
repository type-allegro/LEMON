import { describe, expect, it } from "vitest";
import type { Call } from "../../../shared/app.ts";
import { call } from "../../state/testing.ts";
import type { SceneStep } from "../../scene/types.ts";
import { endedOf, lastEnded } from "./ended.ts";

const gone = (id: string, at: number, change: Partial<Call> = {}): Call =>
  call(id, { state: "ended", ended: { at } as Call["ended"], ...change });
const step = (look: SceneStep["look"], ...calls: string[]) => ({ look, calls });

describe("the conversation whose end is told", () => {
  it("is one that left a step nobody goes on with", () => {
    const calls = [gone("a", 50), call("b")];
    expect(endedOf(calls, [step("stopped", "a"), step("doing", "b")])?.id).toBe("a");
  });
  it("is nobody while others finish the work", () => {
    const calls = [gone("a", 50), call("b")];
    expect(endedOf(calls, [step("done", "a"), step("doing", "b"), step("todo")])).toBeNull();
  });
  it("is the last one when nobody is there and something is left", () => {
    const calls = [gone("a", 50), gone("b", 70)];
    expect(endedOf(calls, [step("done", "a"), step("todo")])?.id).toBe("b");
    expect(endedOf(calls, [step("done", "a"), step("dropped", "b")])).toBeNull();
  });
  it("is told no more once LEMON was called again", () => {
    const calls = [gone("a", 50), call("b", { called: 60 })];
    expect(endedOf(calls, [step("stopped", "a")])).toBeNull();
  });
  it("is none that was started in the app", () => {
    expect(endedOf([gone("a", 50, { origin: "app" })], [step("stopped", "a")])).toBeNull();
  });
  it("of several steps is the last to have ended", () => {
    const calls = [gone("a", 50), gone("b", 70), gone("c", 90), call("d")];
    expect(lastEnded(calls, ["a", "b", "d"])?.id).toBe("b");
    expect(lastEnded(calls, ["d"])).toBeNull();
  });
});
