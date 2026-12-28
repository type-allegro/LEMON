import { describe, expect, it } from "vitest";
import { Next } from "./next.ts";

const OWN = ["--no-sandbox", "/app", "--call", "codex/old@1"];
const call = (id: string, at: number) => ({ id, at });

describe("the program after one that closes", () => {
  it("does not start when nobody started it meanwhile", () => {
    expect(new Next().words(OWN)).toBeNull();
  });

  it("shows the last call, also when the person started it after that", () => {
    const next = new Next();
    next.wants(null);
    expect(next.words(OWN)).toEqual(["--no-sandbox", "/app"]);
    next.wants(call("claude-code/1", 10));
    next.wants(call("codex/2", 20));
    next.wants(null);
    expect(next.words(OWN)).toEqual(["--no-sandbox", "/app", "--call", "codex/2@20"]);
    // The program of an earlier call was slower to start.
    next.wants(call("claude-code/3", 15));
    expect(next.words(OWN)).toEqual(["--no-sandbox", "/app", "--call", "codex/2@20"]);
  });

  it("does not start when LEMON was ended after the call, and does after the next call", () => {
    const next = new Next();
    next.wants(call("codex/1", 10));
    next.forget();
    expect(next.words(OWN)).toBeNull();
    next.wants(null);
    expect(next.words(OWN)).toEqual(["--no-sandbox", "/app"]);
  });

  it("does not start when the system ends the session", () => {
    const next = new Next();
    next.wants(call("codex/1", 10));
    next.never();
    next.wants(call("codex/2", 20));
    expect(next.words(OWN)).toBeNull();
  });
});
