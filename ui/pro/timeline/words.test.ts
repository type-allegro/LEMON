import { expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import { NOON, made } from "./calc/madeEvents.ts";
import { failureOf, textOf, tipOf } from "./words.ts";

const said = (kind: AppEvent["kind"], text: string) =>
  made(1, kind, NOON, { text: { code: "event.line", args: { text }, text } });

it("a message stands without the marks of its code, a command as it ran (section 14.6)", () => {
  const words = "Tell me in `expense add` when a limit is passed.";
  const plain = "Tell me in expense add when a limit is passed";
  for (const kind of ["prompt", "message", "decision"] as const)
    expect(textOf(said(kind, words))).toBe(plain);
  expect(textOf(said("wait", "Is `limits.json` right?"))).toBe("Is limits.json right?");
  expect(tipOf(said("message", words), 1, NOON)).toContain(plain);
  expect(textOf(said("run", "echo `date`"))).toBe("echo `date`");
});

it("what brought nothing says whether it failed or was not let through (section 14.6)", () => {
  const ended = (kind: AppEvent["kind"], more: Partial<AppEvent>) => ({
    ...said(kind, "src/a.ts"),
    ...more,
  });
  for (const kind of ["read", "edit", "check", "run"] as const) {
    expect(failureOf(ended(kind, { ok: true }))).toBe(null);
    expect(failureOf(ended(kind, { ok: null }))).toBe(null);
    expect(failureOf(ended(kind, { ok: false }))).toBe("failed");
    expect(failureOf(ended(kind, { ok: false, denied: true }))).toBe("denied");
  }
  // A merge and a request have words of their own for it, and so has a check that was stopped.
  expect(failureOf(ended("merge", { ok: false }))).toBe(null);
  expect(failureOf(ended("wait", { ok: false }))).toBe(null);
  const text = { code: "event.check.stopped", args: { command: "npm test" }, text: "Stopped" };
  expect(failureOf(ended("check", { ok: false, text }))).toBe(null);

  expect(tipOf(ended("read", { ok: false }), 1, NOON)).toContain("Read failed: src/a.ts");
  const denied = ended("edit", { ok: false, denied: true });
  expect(tipOf(denied, 1, NOON)).toContain("Edit denied: src/a.ts");

  // Only of a check that is over: a command says nothing of a pass, and a check that runs is no news.
  const tip = (kind: AppEvent["kind"], more: Partial<AppEvent>) =>
    tipOf(ended(kind, more), 1, NOON);
  expect(tip("check", { ok: null })).toContain("Checks, result unknown: src/a.ts");
  expect(tip("check", { ok: null, until: null })).toContain("Checks: src/a.ts");
  expect(tip("check", { ok: true })).toContain("Checks: src/a.ts");
  expect(tip("run", { ok: null })).toContain("Run: src/a.ts");
});
