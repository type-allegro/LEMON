import { setTimeout as pause } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Rest, collector } from "./rest.ts";

const MINUTE = 60_000;
afterEach(() => void vi.useRealTimers());

describe("a program at rest", () => {
  it("is collected every ten minutes", () => {
    vi.useFakeTimers();
    const collect = vi.fn();
    new Rest(collect);
    vi.advanceTimersByTime(10 * MINUTE - 1);
    expect(collect).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(collect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(50 * MINUTE);
    expect(collect).toHaveBeenCalledTimes(6);
  });

  it("is not while something goes on, and is a minute after the last of it", () => {
    vi.useFakeTimers();
    const collect = vi.fn();
    const rest = new Rest(collect);
    for (let second = 0; second < 25 * 60; second += 20) {
      rest.stir();
      vi.advanceTimersByTime(20_000);
    }
    expect(collect).toHaveBeenCalledTimes(0);
    rest.stir();
    vi.advanceTimersByTime(MINUTE - 1);
    expect(collect).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(collect).toHaveBeenCalledTimes(1);
  });
});

it("collects what nobody holds any more", async () => {
  const collect = collector();
  const left = new WeakRef({ of: new Array(1_000).fill(0) });
  const held = { of: new Array(1_000).fill(0) };
  const kept = new WeakRef(held);
  // What a script made is held until its turn is over.
  await pause(10);
  collect();
  expect(left.deref()).toBeUndefined();
  expect(kept.deref()).toBe(held);
});
