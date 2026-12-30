import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import { computer } from "../../state/testing.ts";
import { pairedSince, saidOf } from "./state.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const WHY = { code: "x", args: {}, text: "It speaks another protocol." };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  setLanguage("en");
});

/** The words of a row from the first to the last. */
const words = (change: Parameters<typeof computer>[2]) =>
  Object.values(saidOf(computer("nas", 1, change))).filter((one) => one !== null);

describe("what a row says, in its order", () => {
  it("is the state alone while it is connected", () => {
    expect(words({ state: "connected", seen: NOW })).toEqual(["Connected"]);
  });

  it("is the state and when it was seen while it is away, with the day of another day", () => {
    const seen = new Date(2026, 11, 29, 9, 5).getTime();
    expect(words({ state: "away", seen })).toEqual(["Away", "Last seen 09:05"]);
    const before = new Date(2026, 11, 27, 9, 5).getTime();
    expect(words({ state: "away", seen: before })).toEqual(["Away", "Last seen Dec 27, 09:05"]);
    expect(words({ state: "away", seen: null })).toEqual(["Away", "Not seen yet"]);
  });

  it("is the state and the reason once it was refused, and never when it was seen", () => {
    expect(words({ state: "refused", why: WHY, seen: NOW })).toEqual(["Refused", WHY.text]);
    expect(words({ state: "refused", why: null })).toEqual(["Refused"]);
  });

  it("is the same in Korean", () => {
    setLanguage("ko");
    expect(words({ state: "away", seen: NOW })).toEqual(["연결 안 됨", "마지막 연결 14:31"]);
    expect(words({ state: "away", seen: null })).toEqual(["연결 안 됨", "연결 기록 없음"]);
  });
});

describe("who was paired between two lists", () => {
  const nas = computer("nas", 1);
  const refused = computer("studio", 2, { state: "refused", why: WHY });
  const names = (...lists: Parameters<typeof pairedSince>) =>
    pairedSince(...lists).map(({ name }) => name);

  it("is each one that is new, and none that only changed its state", () => {
    expect(names([], [nas])).toEqual(["nas"]);
    expect(names([nas], [{ ...nas, state: "away" }, refused])).toEqual(["studio"]);
    expect(names([nas, refused], [nas])).toEqual([]);
    expect(names([refused], [{ ...refused, state: "connected" }])).toEqual([]);
  });

  it("is also the one that was paired again and kept its key", () => {
    const again = { ...refused, state: "away" as const, why: null };
    expect(names([refused], [again], refused.ref)).toEqual(["studio"]);
    expect(names([refused], [refused], refused.ref)).toEqual([]);
  });
});
