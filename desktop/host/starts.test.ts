import { describe, expect, it } from "vitest";
import { Starts } from "./starts.ts";

/** Looks every 50 ms as a connection does, at hosts that end at once. When it started them. */
function crashing(starts: Starts, from: number, until: number) {
  const started: number[] = [];
  for (let now = from; now <= until; now += 50) {
    const said = starts.look(now, false);
    if (said === "start") started.push(now - from);
    if (said === "stop") return { started, stopped: now - from };
  }
  return { started, stopped: null };
}

describe("when the host is started again", () => {
  it("starts one at once and waits for it", () => {
    const starts = new Starts();
    expect(starts.look(0, false)).toBe("start");
    expect(starts.look(100, true)).toBe("wait");
    expect(starts.look(19_900, true)).toBe("wait");
  });

  it("starts one that went away at once, then after 1, 2 and 5 s, and stops after five failures", () => {
    const starts = new Starts();
    starts.look(0, false);
    starts.answered();
    const { started, stopped } = crashing(starts, 10_000, 60_000);
    // The look that sees one end comes 50 ms after its start.
    expect(started).toEqual([0, 1_050, 3_100, 8_150]);
    // The last one is given a second, in which another host could answer.
    expect(stopped).toBe(9_200);
    expect(starts.look(90_000, false)).toBe("stop");
  });

  it("counts the failures of a minute", () => {
    const starts = new Starts();
    starts.look(0, false);
    for (let now = 10_000; now < 200_000; now += 20_000) {
      starts.answered();
      let said = starts.look(now, false);
      for (let later = now; said === "wait"; later += 100) said = starts.look(later, false);
      expect(said, String(now)).toBe("start");
    }
  });

  it("takes a host that runs and never answers for a failure", () => {
    const starts = new Starts();
    starts.look(0, false);
    expect(starts.look(20_000, true)).toBe("start");
  });

  it("begins anew when the person asks", () => {
    const starts = new Starts();
    const { stopped } = crashing(starts, 0, 60_000);
    expect(stopped).not.toBeNull();
    starts.ask();
    expect(starts.look(61_000, false)).toBe("start");
  });

  it("does not wait any longer when the person asks", () => {
    const starts = new Starts();
    starts.look(0, false);
    starts.answered();
    // Gone twice: the second time it waits a second.
    expect(starts.look(1_000, false)).toBe("start");
    starts.answered();
    expect(starts.look(2_000, false)).toBe("wait");
    expect(starts.look(2_500, false)).toBe("wait");
    starts.ask();
    expect(starts.look(2_550, false)).toBe("start");
  });
});
