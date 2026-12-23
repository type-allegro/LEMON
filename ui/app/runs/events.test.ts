import { describe, expect, it } from "vitest";
import type { RunEvent } from "../../runtime";
import {
  describeEvent,
  emptyLog,
  gapLimit,
  incomplete,
  labelEvents,
  missedWhileAway,
  reduceEvents,
  type EventLog,
} from "./events";
import { event, stateEvent } from "./testing";

const at = (seq: number): RunEvent => stateEvent(seq, "running", "paused");
const logAt = (last: number, gaps = 0): EventLog => ({
  events: Array.from({ length: last }, (_, i) => at(i + 1)),
  last,
  gaps,
});

describe("event reducer", () => {
  it("applies only last + 1, drops duplicates and late events, and refetches on a gap", () => {
    // Last applied is 3. The batch 4, 4, 2, 6 applies 4, drops the second 4 and the late 2, and 6 is a gap.
    const reduced = reduceEvents(logAt(3), [at(4), at(4), at(2), at(6)]);
    expect(reduced.applied.map((e) => e.seq)).toEqual([4]);
    expect(reduced.dropped).toBe(2);
    expect(reduced.log.last).toBe(4);
    expect(reduced.log.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(reduced.refetchFrom).toBe(4);
    expect(reduced.log.gaps).toBe(1);
  });

  it("applies a clean run of events in order and resets the gap count", () => {
    const reduced = reduceEvents(logAt(2, 2), [at(3), at(4), at(5)], { last: 5, more: false });
    expect(reduced.applied.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(reduced.refetchFrom).toBeNull();
    expect(reduced.log.gaps).toBe(0);
  });

  it("never applies an event above the first missing one, even when it arrives first", () => {
    const reduced = reduceEvents(emptyLog, [at(2), at(1)]);
    expect(reduced.applied).toEqual([]);
    expect(reduced.log.last).toBe(0);
    expect(reduced.refetchFrom).toBe(0);
  });

  it("treats a batch that ends below the host's last without more as a gap", () => {
    const short = reduceEvents(logAt(1), [at(2)], { last: 4, more: false });
    expect(short.applied.map((e) => e.seq)).toEqual([2]);
    expect(short.refetchFrom).toBe(2);
    // With more pending it is just a page.
    expect(reduceEvents(logAt(1), [at(2)], { last: 4, more: true }).refetchFrom).toBeNull();
    // An empty answer from a host that is level with us is not a gap.
    expect(reduceEvents(logAt(4), [], { last: 4, more: false }).refetchFrom).toBeNull();
  });

  it("calls the history incomplete after three gaps in a row", () => {
    let log = logAt(1);
    for (let i = 0; i < gapLimit; i += 1) {
      expect(incomplete(log)).toBe(false);
      log = reduceEvents(log, [at(log.last + 2)]).log;
    }
    expect(log.gaps).toBe(gapLimit);
    expect(incomplete(log)).toBe(true);
    expect(incomplete(reduceEvents(log, [at(log.last + 1)]).log)).toBe(false);
  });

  it("does not change the log it was given", () => {
    const before = logAt(2);
    const events = before.events;
    reduceEvents(before, [at(3)]);
    expect(before.last).toBe(2);
    expect(before.events).toBe(events);
  });
});

describe("while you were away", () => {
  it("marks events above the seen mark, up to what existed when the panel opened", () => {
    expect(missedWhileAway(5, 3, 6)).toBe(true);
    expect(missedWhileAway(6, 3, 6)).toBe(true);
    expect(missedWhileAway(3, 3, 6)).toBe(false);
    // Events that arrive while the panel is open are not missed.
    expect(missedWhileAway(7, 3, 6)).toBe(false);
    // Nothing was ever seen, or the extent is not known yet.
    expect(missedWhileAway(2, 0, 6)).toBe(false);
    expect(missedWhileAway(5, 3, null)).toBe(false);
  });
});

describe("labelling events", () => {
  it("labels exactly the events that were missed, and none when nothing was seen", () => {
    const { events } = logAt(6);
    expect(labelEvents(events, 3, 6).map((l) => [l.event.seq, l.away])).toEqual([
      [1, false],
      [2, false],
      [3, false],
      [4, true],
      [5, true],
      [6, true],
    ]);
    expect(labelEvents(events, 0, 6).some((l) => l.away)).toBe(false);
    expect(labelEvents(events, 3, null).some((l) => l.away)).toBe(false);
  });
});

describe("event lines", () => {
  it("names process IDs and times for attempt events", () => {
    const started = describeEvent({
      kind: "attempt.started",
      attempt: "att-1",
      task: "implementation",
      pid: 777,
      startedAt: 1_700_000_001_000,
    });
    expect(started).toContain("process 777");
    expect(started).toContain("att-1");
    const ended = describeEvent({
      kind: "attempt.ended",
      attempt: "att-1",
      task: "regression",
      state: "failed",
      startedAt: 1_700_000_001_000,
      endedAt: 1_700_000_002_000,
      pid: 778,
      exitCode: 2,
      failure: { kind: "exitStatus", message: "The worker exited with 2." },
    });
    expect(ended).toContain("process 778");
    expect(ended).toContain("exit code 2");
    expect(ended).toContain("exitStatus: The worker exited with 2.");
    expect(ended).toMatch(/started \d\d:\d\d:\d\d, ended \d\d:\d\d:\d\d/);
  });

  it("gives every event kind one line of text", () => {
    const lines = [
      event(1, { kind: "run.hold", hold: true }),
      event(2, { kind: "run.cancelRequested", task: null }),
      event(3, { kind: "attempt.dropped", attempt: "a", task: "regression", reason: "late" }),
      event(4, { kind: "run.approved", change: "c", revision: 9 }),
    ].map((e) => describeEvent(e.event));
    for (const line of lines) expect(line).not.toContain("\n");
    expect(lines[2]).toContain("late");
  });
});
