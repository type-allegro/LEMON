import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Closing } from "./closing.ts";

/** A window whose work is counted in `after` ms. */
function rig(running: number, after = 0) {
  const seen: string[] = [];
  const closing = new Closing({
    running: () => new Promise((done) => setTimeout(() => done(running), after)),
    ask: (count) => seen.push(`ask ${count}`),
    close: () => seen.push("close"),
  });
  return { closing, seen };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("closing the window", () => {
  it("asks nothing when nothing runs", async () => {
    const { closing, seen } = rig(0);
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(["close"]);
    expect(closing.wanted()).toBe(true);
  });

  it("asks once when work runs, and waits for the person", async () => {
    const { closing, seen } = rig(2);
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    closing.heard();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual(["ask 2"]);
    expect(closing.wanted()).toBe(true);
  });

  it("closes when the page does not answer within 2 s", async () => {
    const { closing, seen } = rig(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(1_990);
    expect(seen).toEqual(["ask 1"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(seen).toEqual(["ask 1", "close"]);
  });

  it("closes at once the second time, also while it counts", async () => {
    const { closing, seen } = rig(1, 500);
    expect(closing.wanted()).toBe(false);
    expect(closing.wanted()).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen).toEqual([]);
  });

  it("does not wait for a count that does not come", async () => {
    const { closing, seen } = rig(1, 60_000);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(1_010);
    expect(seen).toEqual(["close"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual(["close"]);
  });

  it("asks again after the window stayed", async () => {
    const { closing, seen } = rig(1);
    closing.wanted();
    await vi.advanceTimersByTimeAsync(10);
    closing.heard();
    closing.over();
    closing.stays();
    expect(closing.wanted()).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual(["ask 1", "ask 1"]);
  });
});
