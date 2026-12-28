// The type of an event's detail (docs/extension.md section 21.1): the keys of each kind, so that a
// wrong key does not compile. `npx tsc --noEmit -p sdk` checks this file: a line below that compiled
// without its error would fail there.
import { expect, it } from "vitest";
import { checkResult, type LogEvent } from "../src/index.js";

it("takes the keys the host reads for each kind", () => {
  const events: LogEvent[] = [
    { kind: "prompt", summary: "Add it", detail: { text: "Add it\nPlease" } },
    { kind: "message", summary: "Done", detail: { text: "Done.", phase: "final" } },
    {
      kind: "command",
      summary: "npm test",
      detail: { command: "npm test", exitCode: 0, failed: false, output: "ok", durationMs: 12 },
    },
    { kind: "command", summary: "npm test" },
    {
      kind: "tool",
      summary: "Searched",
      detail: { name: "search", input: { q: 1 }, failed: true },
    },
    { kind: "step", summary: "Plan", detail: { stepKind: "plan" } },
    { kind: "edit", summary: "", files: ["a.txt"] },
    { kind: "note", summary: "", detail: { key: "port", value: "8080", paths: ["a.txt"] } },
  ];
  expect(events).toHaveLength(8);
});

it("does not compile with another key or another type", () => {
  const wrong: LogEvent[] = [
    // @ts-expect-error `exit` is not a key: it is `exitCode`.
    { kind: "command", summary: "npm test", detail: { exit: 1 } },
    // @ts-expect-error `exit_code` is not a key either.
    { kind: "command", summary: "npm test", detail: { exit_code: 1 } },
    // @ts-expect-error the exit code is a number.
    { kind: "command", summary: "npm test", detail: { exitCode: "1" } },
    // @ts-expect-error `failed` is true or false.
    { kind: "command", summary: "npm test", detail: { failed: 1 } },
    // @ts-expect-error `phase` belongs to a message.
    { kind: "prompt", summary: "Add it", detail: { phase: "final" } },
    // @ts-expect-error a step names its kind in `stepKind`.
    { kind: "step", summary: "Plan", detail: { kind: "plan" } },
    // @ts-expect-error an edit has no detail.
    { kind: "edit", summary: "", files: ["a.txt"], detail: { path: "a.txt" } },
    // @ts-expect-error a note has a key and a value.
    { kind: "note", summary: "", detail: { key: "port" } },
  ];
  expect(wrong).toHaveLength(8);
});

it("says how a check ended, and that nobody told it", () => {
  expect(checkResult({ exitCode: 0, failed: false })).toBe("passed");
  expect(checkResult({ exitCode: 2, failed: true })).toBe("failed");
  expect(checkResult({ exitCode: 1, failed: false })).toBe("failed");
  expect(checkResult({ exitCode: null, failed: true })).toBe("failed");
  expect(checkResult({ exitCode: null, failed: false })).toBe("untold");
});
