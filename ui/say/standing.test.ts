import { describe, expect, it } from "vitest";
import type { Call, Reach } from "../../shared/app.ts";
import { call } from "../state/testing.ts";
import { deedsOf, isAtLimit, isInLemon, standingOf, wayOf, whyNever } from "./standing.ts";

const reach = (change: Partial<Reach> = {}): Reach => ({
  ...{ by: "hooks", send: "turn", why: null, hold: null },
  ...change,
});
const of = (state: Call["state"], change: Partial<Reach> = {}, more: Partial<Call> = {}) =>
  call("a", { state, reach: reach(change), ...more });

describe("how a conversation stands", () => {
  it("says what holds it before what it does", () => {
    expect(standingOf(of("working"))).toBe("works");
    expect(standingOf(of("waiting"))).toBe("works");
    expect(standingOf(of("idle"))).toBe("rests");
    for (const state of ["working", "waiting", "idle"] as const) {
      expect(standingOf(of(state, { hold: "pause" }))).toBe("paused");
      expect(standingOf(of(state, { hold: "stop" }))).toBe("stopping");
    }
    expect(standingOf(of("ended", { hold: "pause" }))).toBe("ended");
  });

  it("says that a usage limit ended its turn, in the place of that it rests", () => {
    const limit = { at: 1, text: "You’ve reached your limit.", until: null };
    expect(standingOf(of("idle", {}, { limit }))).toBe("limit");
    expect(deedsOf(of("idle", {}, { limit }))).toEqual([]);
    expect(standingOf(of("idle", {}, { limit: null }))).toBe("rests");
    // What the person did with it goes before, and so does a turn that has begun.
    expect(standingOf(of("idle", { hold: "pause" }, { limit }))).toBe("paused");
    expect(standingOf(of("working", {}, { limit }))).toBe("works");
    expect(standingOf(of("ended", {}, { limit }))).toBe("ended");
    expect([of("idle", {}, { limit }), of("working", {}, { limit })].map(isAtLimit)).toEqual([
      true,
      false,
    ]);
  });

  it("has its buttons whatever runs it, and none of the three where nothing reaches it", () => {
    for (const by of ["lemon", "daemon", "hooks"] as const) {
      expect(deedsOf(of("working", { by }))).toEqual(["pause", "stop"]);
      expect(deedsOf(of("waiting", { by }))).toEqual(["pause", "stop"]);
      expect(deedsOf(of("working", { by, hold: "stop" }))).toEqual(["stop"]);
      expect(deedsOf(of("idle", { by, hold: "pause" }))).toEqual(["continue"]);
      expect(deedsOf(of("idle", { by }))).toEqual([]);
    }
    for (const state of ["working", "waiting", "idle"] as const)
      expect(deedsOf(of(state, { by: "none" }))).toEqual([]);
  });

  it("goes on when it has ended, unless nothing takes a message", () => {
    for (const by of ["lemon", "hooks", "none"] as const)
      expect(deedsOf(of("ended", { by, send: "takes" }))).toEqual(["goOn"]);
    expect(deedsOf(of("ended", { send: "never" }))).toEqual([]);
    expect(deedsOf(of("ended", { send: "takes" }, { session: null }))).toEqual([]);
  });
});

describe("the way of a message", () => {
  it("is there where the host names one and has read something of the conversation", () => {
    for (const send of ["now", "tool", "turn", "takes"] as const)
      expect(wayOf(of("working", { send }))).toBe(send);
    expect(wayOf(of("working", { send: "never" }))).toBeNull();
    expect(wayOf(of("working", {}, { session: null }))).toBeNull();
  });

  it("is not there for a reason in one sentence", () => {
    const why = { code: "session.refused.cursor", args: {}, text: "In its own words." };
    expect(whyNever(of("idle", { send: "never", why }))).toBe(
      "Cursor takes messages in its own chat.",
    );
    expect(whyNever(of("idle", {}, { session: null }))).toBe(
      "LEMON has not read this conversation yet.",
    );
    expect(whyNever(of("idle", { send: "never" }))).toBe("This conversation takes no messages.");
  });
});

it("marks only a conversation that was called and that LEMON runs", () => {
  expect(isInLemon(of("idle", { by: "lemon" }))).toBe(true);
  expect(isInLemon(of("idle", { by: "lemon" }, { origin: "app" }))).toBe(false);
  expect(isInLemon(of("idle", { by: "daemon" }))).toBe(false);
});
