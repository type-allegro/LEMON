// @vitest-environment jsdom
// A VERIFY step that failed looks failed (docs/extension.md section 6.4, session-live-*.png): its
// icon and its kind word say so before its text does, from the host's code or the exit codes of
// the commands it holds, never from its English text.
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { Step } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import enCatalog from "../l10n/steps.en.json";
import { StepList, stepIcon, stepOutcome, untoldCheck } from "./StepList";

afterEach(cleanup);
beforeEach(() => setCatalog("en", enCatalog));

function step(extra: Partial<Step> = {}): Step {
  return {
    id: 1,
    session: 1,
    episode: 1,
    at: 1_000_000,
    kind: "verify",
    text: "npm test",
    textCode: null,
    provenance: "fact",
    source: "event",
    kindBy: "lemon",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: 1,
    ...extra,
  };
}

const code = (name: string): Coded => ({ code: name, args: {}, text: "" });

function command(id: number, exitCode: number | null): JournalEvent {
  return {
    id,
    at: 1_000_000 + id,
    step: 1,
    summary: `npm test (exit ${exitCode})`,
    detail: {
      kind: "command",
      command: "npm test",
      exitCode,
      // Without an exit code and without the mark of a failure, nobody told the result.
      failed: exitCode !== null && exitCode !== 0,
      check: true,
      output: "",
      durationMs: 10,
      declined: false,
    },
  } as JournalEvent;
}

describe("stepOutcome", () => {
  it("reads the host's code of a check first", () => {
    expect(stepOutcome(step({ textCode: code("steps.fact.failed") }))).toBe("failed");
    expect(stepOutcome(step({ textCode: code("steps.fact.failedNoExit") }))).toBe("failed");
    expect(stepOutcome(step({ textCode: code("steps.fact.passed") }))).toBe("passed");
    expect(stepOutcome(step({ textCode: code("steps.verified") }))).toBe("passed");
  });

  it("falls back to the exit codes of its commands, failed if any did not exit 0", () => {
    expect(stepOutcome(step(), [command(1, 0)])).toBe("passed");
    expect(stepOutcome(step(), [command(1, 1), command(2, 0)])).toBe("failed");
    expect(stepOutcome(step(), [command(1, null)])).toBeNull();
    expect(stepOutcome(step())).toBeNull();
    // The English text says nothing about the outcome.
    expect(stepOutcome(step({ text: "npm test failed (exit 1)" }))).toBeNull();
  });

  it("a failure without an exit code is a failure, and a result nobody told is none", () => {
    const told = command(1, null);
    (told.detail as { failed: boolean }).failed = true;
    expect(stepOutcome(step(), [told])).toBe("failed");
    expect(untoldCheck(step(), [told])).toBe(false);
    expect(untoldCheck(step(), [command(1, null)])).toBe(true);
    // A command that passed beside it is not the result of the check.
    const other = command(2, 0);
    (other.detail as { check: boolean }).check = false;
    expect(stepOutcome(step(), [command(1, null), other])).toBeNull();
    expect(stepOutcome(step({ textCode: code("steps.fact.untold") }))).toBeNull();
    // An agent's claim that names no check has neither.
    expect(untoldCheck(step())).toBe(false);
  });

  it("is only for VERIFY", () => {
    expect(stepOutcome(step({ kind: "fixed" }), [command(1, 1)])).toBeNull();
    expect(stepIcon("fixed", null)).toBe("codicon-pass");
    expect(stepIcon("verify", null)).toBe("codicon-verified");
  });
});

describe("a stop the person asked for (N3-P2-5)", () => {
  it("has the neutral stop icon, not the error's, and is kept out of the error color", () => {
    const stopped = step({
      kind: "blocked",
      text: "Stopped by you",
      textCode: { code: "steps.fact.stopped", args: {}, text: "Stopped by you" },
    });
    const blocked = step({ id: 2, kind: "blocked", text: "Waiting for a token", textCode: null });
    const { container } = render(<StepList steps={[stopped, blocked]} started={1_000_000} />);
    const rows = [...container.querySelectorAll<HTMLElement>('.lm-step[data-kind="blocked"]')];
    expect(rows.map((row) => row.textContent?.includes("Stopped by you"))).toEqual([true, false]);
    expect(rows[0]!.hasAttribute("data-stopped")).toBe(true);
    expect(rows[0]!.getAttribute("data-choice")).toBe("stopped");
    expect(rows[0]!.querySelector(".lm-step-kind")?.textContent).toBe("STOPPED");
    expect(rows[0]!.querySelector(".lm-step-icon")?.className).toContain("codicon-debug-stop");
    expect(rows[0]!.querySelector(".lm-step-icon")?.className).not.toContain("codicon-error");
    // Another BLOCKED step keeps its error icon and color.
    expect(rows[1]!.hasAttribute("data-stopped")).toBe(false);
    expect(rows[1]!.hasAttribute("data-choice")).toBe(false);
    expect(rows[1]!.querySelector(".lm-step-kind")?.textContent).toBe("BLOCKED");
    expect(rows[1]!.querySelector(".lm-step-icon")?.className).toContain("codicon-error");
  });
});

describe("the VERIFY row", () => {
  it("draws a failed check with the error icon and a passed one with the pass icon", () => {
    const { container, rerender } = render(
      <StepList steps={[step({ textCode: code("steps.fact.failed") })]} started={1_000_000} />,
    );
    const row = () => container.querySelector('.lm-step[data-kind="verify"]') as HTMLElement;
    expect(row().getAttribute("data-outcome")).toBe("failed");
    expect(row().querySelector(".lm-step-icon")?.className).toContain("codicon-error");
    rerender(
      <StepList steps={[step({ textCode: code("steps.fact.passed") })]} started={1_000_000} />,
    );
    expect(row().getAttribute("data-outcome")).toBe("passed");
    expect(row().querySelector(".lm-step-icon")?.className).toContain("codicon-pass");
    rerender(<StepList steps={[step()]} started={1_000_000} />);
    expect(row().hasAttribute("data-outcome")).toBe(false);
  });

  it("says that a check ran and that its result was not told, without the mark of a verified one", () => {
    const text = "npm test ran, its result was not told";
    const untold = { code: "steps.fact.untold", args: { check: "npm test" }, text };
    const { container } = render(
      <StepList steps={[step({ text, textCode: untold })]} started={1_000_000} />,
    );
    const row = container.querySelector('.lm-step[data-kind="verify"]') as HTMLElement;
    expect(row.textContent).toContain(text);
    expect(row.textContent).not.toMatch(/passed/i);
    expect(row.hasAttribute("data-outcome")).toBe(false);
    const icon = row.querySelector(".lm-step-icon")?.className;
    expect(icon).toContain("codicon-unverified");
    expect(icon).not.toMatch(/codicon-(verified|pass)\b/);
  });

  it("colors a failed check red and a passed one green, its kind word too", () => {
    const css = readFileSync("extension/webview/steps/steps.css", "utf8");
    // A BLOCKED step is red too, unless it is the person's choice: a stop they asked for or a
    // request they declined (N3-P2-5, N4-P2-5).
    expect(css).toMatch(
      /\.lm-step:is\(\[data-outcome="failed"\], \[data-kind="blocked"\]:not\(\[data-choice\]\)\) > \.lm-step-icon,\s*\.lm-step:is\(\[data-outcome="failed"\], \[data-kind="blocked"\]:not\(\[data-choice\]\)\)\s*> \.lm-step-main\s*\.lm-step-kind \{\s*color: var\(--vscode-errorForeground/,
    );
    // One green for both, the one of an added file: testing.iconPassed is a mint a light editor
    // hardly shows (G8-DESIGN-8 P2-15).
    expect(css).toMatch(
      /\.lm-step:is\(\[data-outcome="passed"\], \[data-kind="fixed"\]\) > \.lm-step-icon,\s*\.lm-step:is\(\[data-outcome="passed"\], \[data-kind="fixed"\]\) > \.lm-step-main \.lm-step-kind \{\s*color: var\(\s*--vscode-gitDecoration-addedResourceForeground/,
    );
  });

  it("writes a time once for a run of steps in the same second", () => {
    const { container } = render(
      <StepList
        steps={[step({ id: 1, seq: 1 }), step({ id: 2, seq: 2, at: 1_000_400 })]}
        started={1_000_000}
      />,
    );
    const times = Array.from(container.querySelectorAll(".lm-step-time"));
    expect(times.map((time) => time.className)).toEqual([
      "lm-step-time",
      "lm-step-time lm-step-time-same",
    ]);
  });
});
