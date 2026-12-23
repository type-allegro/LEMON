// @vitest-environment jsdom
// Interpretation steps (docs/extension.md section 9.5, check I14): the three provenance labels,
// the plan of the context rail, the steps of an agent card, English and Korean, with fixtures.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { PlanItem, Step } from "../../src/shared/session";
import { setCatalog } from "../l10n";
import enCatalog from "../l10n/steps.en.json";
import koCatalog from "../l10n/steps.ko.json";
import { looseValues, sentence } from "../sentence";
import { sheet } from "../session/cascadeTest";
import {
  AgentSteps,
  PlanPanel,
  planLeft,
  planProgress,
  ProvenanceBadge,
  ruleOf,
  StepList,
  stepText,
} from "./StepList";
afterEach(cleanup);
beforeEach(() => setCatalog("en", enCatalog));

let nextId = 1;
function step(extra: Partial<Step> = {}): Step {
  const id = nextId++;
  return {
    id,
    session: 1,
    episode: 1,
    at: 1_000_000 + id * 1000,
    kind: "progress",
    text: "Reading the storage layer",
    textCode: null,
    provenance: "claim",
    source: "report_step",
    kindBy: "agent",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: id,
    ...extra,
  };
}

const items: PlanItem[] = [
  { text: "Read storage", status: "completed", source: "todo" },
  { text: "Add limits", status: "in_progress", source: "todo" },
  { text: "Run the tests", status: "pending", source: "todo" },
  { text: "Ship it", status: "blocked", source: "todo" },
];

const inferred: Coded = {
  code: "steps.investigating",
  args: { module: "src/budget", count: 3 },
  text: "Looking through src/budget (3 files)",
};

function fixture(): Step[] {
  return [
    step({ kind: "next", text: "Start with the budget folder." }),
    step({
      kind: "progress",
      text: "Looking through src/budget (3 files)",
      textCode: inferred,
      provenance: "inference",
      source: "rule:investigating",
      kindBy: "lemon",
    }),
    step({
      kind: "verify",
      text: "npm test failed (exit 1)",
      provenance: "fact",
      source: "event",
      kindBy: "lemon",
    }),
  ];
}

describe("provenance labels (I14, section 9.1)", () => {
  it("writes Agent claim, LEMON inference and Fact, one per provenance, in English", () => {
    render(<StepList steps={fixture()} started={1_000_000} tool="claude-code" />);
    const rows = screen.getAllByRole("listitem").filter((li) => li.hasAttribute("data-step"));
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Agent claim")).toBeTruthy();
    expect(within(rows[1]!).getByText("LEMON inference")).toBeTruthy();
    expect(within(rows[2]!).getByText("Fact")).toBeTruthy();
    for (const row of rows) {
      const labels = row.querySelectorAll(".lm-prov");
      expect(labels).toHaveLength(1);
      expect(labels[0]!.getAttribute("data-provenance")).toBe(row.getAttribute("data-provenance"));
    }
  });

  it("writes the same three labels in Korean", () => {
    setCatalog("ko", koCatalog);
    render(<StepList steps={fixture()} tool="codex" />);
    expect(screen.getByText("에이전트 주장")).toBeTruthy();
    expect(screen.getByText("LEMON 추론")).toBeTruthy();
    expect(screen.getByText("사실")).toBeTruthy();
  });

  it("gives each provenance its own icon and border class, so that color is not the only signal", () => {
    const { container } = render(<StepList steps={fixture()} tool="cursor" />);
    expect(container.querySelector(".lm-prov-claim .codicon-comment")).toBeTruthy();
    expect(container.querySelector(".lm-prov-inference .codicon-lightbulb")).toBeTruthy();
    // `Fact` has the check every page draws (Changes too), never the eye of reading (N3-P2-24).
    expect(container.querySelector(".lm-prov-fact .codicon-check")).toBeTruthy();
    expect(container.querySelector(".lm-prov-fact .codicon-eye")).toBeNull();
    // The claim badge is gray with a dashed outline whichever tool made it: no tool class, no tool color.
    const claim = container.querySelector(".lm-prov-claim")!;
    expect([...claim.classList].some((name) => name.startsWith("lm-tool-"))).toBe(false);
    const css = readFileSync(join(process.cwd(), "extension/webview/steps/steps.css"), "utf8");
    expect(/[.]lm-prov-claim [{][^}]*border-style: dashed/.test(css)).toBe(true);
    expect(/[.]lm-prov-claim [{][^}]*color:/.test(css)).toBe(false);
    expect(css).not.toContain("--lm-prov-tool");
  });

  it("names the rule of an inference in its tooltip, in both languages", () => {
    const { rerender } = render(<ProvenanceBadge provenance="inference" rule="fixed" />);
    expect(screen.getByText("LEMON inference").parentElement!.title).toBe(
      "LEMON concluded this from facts. Rule: a check failed, then files were edited, then the same check passed",
    );
    setCatalog("ko", koCatalog);
    rerender(<ProvenanceBadge provenance="inference" rule="fixed" />);
    expect(screen.getByText("LEMON 추론").parentElement!.title).toContain("규칙: 검사가 실패한 뒤");
  });

  it("has a tooltip for each provenance without a rule", () => {
    const { rerender } = render(<ProvenanceBadge provenance="claim" />);
    expect(screen.getByText("Agent claim").parentElement!.title).toBe("The agent's own words");
    rerender(<ProvenanceBadge provenance="fact" />);
    expect(screen.getByText("Fact").parentElement!.title).toBe("An event LEMON observed");
  });
});

describe("the step rows", () => {
  it("shows the kind in capitals and the host sentence in the language of the person", () => {
    const steps = fixture();
    const { rerender } = render(<StepList steps={steps} />);
    expect(screen.getByText("NEXT")).toBeTruthy();
    expect(screen.getByText(sentence("Looking through src/budget (3 files)"))).toBeTruthy();
    setCatalog("ko", koCatalog);
    rerender(<StepList steps={steps} />);
    expect(screen.getByText("다음")).toBeTruthy();
    expect(screen.getByText(sentence("살펴보는 중: src/budget (파일 3개)"))).toBeTruthy();
    // The agent's own words are never translated.
    expect(screen.getByText("Start with the budget folder.")).toBeTruthy();
  });

  it("shows the time since the start of the episode", () => {
    const first = step({ at: 1_000_000 + 41_000 });
    render(<StepList steps={[first]} started={1_000_000} />);
    expect(screen.getByText("00:41")).toBeTruthy();
  });

  it("marks a kind that LEMON chose", () => {
    render(<StepList steps={fixture()} />);
    const kinds = screen.getAllByText(/^(NEXT|PROGRESS|VERIFY)$/);
    expect(kinds.map((k) => k.title)).toEqual(["", "Kind chosen by LEMON", "Kind chosen by LEMON"]);
  });

  it("keeps the sentence of a plan's item whole beside its icon", () => {
    const text = 'Return "0 km" for 0 meters, then run 3 tests with --no-daemon';
    const planned: PlanItem[] = [{ text, status: "pending", source: "todo" }];
    const { container } = render(<StepList steps={[step({ kind: "plan", items: planned })]} />);
    const item = container.querySelector(".lm-step-items li")!;
    expect(item.querySelectorAll(".lm-keep").length).toBeGreaterThan(1);
    expect(item.lastElementChild!.textContent).toBe(text);
    const styles = sheet("extension/webview/webview.css", "extension/webview/steps/steps.css");
    expect(looseValues(item, styles)).toEqual([]);
  });

  it("lists the items of a plan step with their status in words", () => {
    render(<StepList steps={[step({ kind: "plan", text: "Our plan", items })]} />);
    const list = screen.getAllByRole("list").find((l) => l.classList.contains("lm-step-items"))!;
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    expect(list.textContent).toContain("done: Read storage");
    expect(list.textContent).toContain("in progress: Add limits");
    expect(list.textContent).toContain("pending: Run the tests");
    expect(list.textContent).toContain("blocked: Ship it");
  });

  it("collapses a plan that a newer plan replaced", () => {
    const old = step({ kind: "plan", text: "First plan", items: items.slice(0, 1) });
    const next = step({ kind: "plan", text: "Second plan", items, supersedes: old.id });
    const { container } = render(<StepList steps={[old, next]} started={1_000_000} />);
    const details = container.querySelector(".lm-step-replaced details") as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(within(details).getByText(/Earlier plan at/)).toBeTruthy();
    expect(screen.getByText("Second plan")).toBeTruthy();
  });

  it("folds the events of a step and opens them with Show all events", () => {
    const one = step({ events: [7, 8] });
    const events = [7, 8].map(
      (id) =>
        ({
          id,
          at: 1_000_000 + id * 10,
          summary: `Read file ${id}`,
          step: one.id,
          detail: { kind: "read", paths: [`${id}.ts`] },
        }) as JournalEvent,
    );
    const { container, rerender } = render(
      <StepList steps={[one]} events={events} started={1_000_000} />,
    );
    const details = container.querySelector(".lm-step-events") as HTMLDetailsElement;
    expect(within(details).getByText("2 events")).toBeTruthy();
    expect(details.open).toBe(false);
    rerender(<StepList steps={[one]} events={events} started={1_000_000} showAllEvents />);
    expect((container.querySelector(".lm-step-events") as HTMLDetailsElement).open).toBe(true);
  });

  it("uses the singular for one event and Korean without a plural form", () => {
    const one = step();
    const events = [
      {
        id: 1,
        at: 1_000_100,
        summary: "Read a.ts",
        step: one.id,
        detail: { kind: "read", paths: ["a.ts"] },
      } as JournalEvent,
    ];
    const { rerender } = render(<StepList steps={[one]} events={events} />);
    expect(screen.getByText("1 event")).toBeTruthy();
    setCatalog("ko", koCatalog);
    rerender(<StepList steps={[one]} events={events} />);
    expect(screen.getByText("이벤트 1개")).toBeTruthy();
  });

  it("draws nothing for no steps", () => {
    const { container } = render(<StepList steps={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("opens a collapsed plan from the keyboard (summary is focusable)", () => {
    const old = step({ kind: "plan", text: "First plan" });
    const next = step({ kind: "plan", text: "Second plan", supersedes: old.id });
    const { container } = render(<StepList steps={[old, next]} />);
    const summary = container.querySelector(".lm-step-replaced summary") as HTMLElement;
    summary.focus();
    expect(document.activeElement).toBe(summary);
    fireEvent.click(summary);
  });
});

describe("the plan of the context rail", () => {
  it("shows the count, the bar, the items and where the plan came from", () => {
    render(<PlanPanel plan={items} tool="claude-code" />);
    expect(screen.getByText("PLAN")).toBeTruthy();
    expect(screen.getByText("1 of 4 done")).toBeTruthy();
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("4");
    expect(bar.getAttribute("aria-label")).toBe("Plan progress: 1 of 4 done");
    const current = document.querySelector("[aria-current='step']")!;
    expect(current.textContent).toContain("Add limits");
    expect(screen.getByText("Agent claim")).toBeTruthy();
    expect(screen.getByText("from its todo list")).toBeTruthy();
  });

  it("names each source of a plan", () => {
    const from = (source: string, text: string) => {
      const { unmount } = render(<PlanPanel plan={[{ text: "x", status: "pending", source }]} />);
      expect(screen.getByText(text)).toBeTruthy();
      unmount();
    };
    from("codex-plan", "from its plan updates");
    from("report_step", "from report_step");
    from("exit-plan", "from its plan");
    from("commentary", "from its messages");
  });

  it("says so when the agent has no plan", () => {
    render(<PlanPanel plan={[]} />);
    expect(screen.getByText("The agent has not listed the steps of its plan yet.")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("writes the plan in Korean", () => {
    setCatalog("ko", koCatalog);
    render(<PlanPanel plan={items} />);
    expect(screen.getByText("4개 중 1개 완료")).toBeTruthy();
    expect(screen.getByText("할 일 목록에서")).toBeTruthy();
    expect(document.querySelector("[aria-current='step']")!.textContent).toContain(
      "진행 중: Add limits",
    );
  });

  it("counts completed items", () => {
    expect(planProgress(items)).toEqual({ done: 1, total: 4 });
    expect(planProgress([])).toEqual({ done: 0, total: 0 });
  });

  it.each(["left", "stopped"] as const)(
    "says in words how much of a %s plan the agent marked, and reads as nothing under way",
    (halt) => {
      const { container } = render(<PlanPanel plan={items} halt={halt} />);
      expect(screen.getByText("Ended with 1 of 4 marked done")).toBeTruthy();
      expect(screen.queryByText("1 of 4 done")).toBeNull();
      // As on a Run's card: the bar is for a plan that is worked on or finished.
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(container.querySelector("[aria-current]")).toBeNull();
      expect(container.querySelector(".codicon-modifier-spin")).toBeNull();
      const item = container.querySelector('[data-status="in_progress"]')!;
      expect(item.classList.contains("lm-plan-in_progress")).toBe(false);
      const css = readFileSync(join(process.cwd(), "extension/webview/steps/steps.css"), "utf8");
      expect(css).toMatch(/\.lm-plan-in_progress \.lm-plan-text \{\s*font-weight: 700/);
      // Where a session stopped is known; what an agent that was done did not mark is not.
      expect(item.querySelector(".codicon")!.classList).toContain(
        halt === "left" ? "codicon-circle-large-outline" : "codicon-debug-stop",
      );
      expect(
        [...container.querySelectorAll(".lm-plan-item .lm-sr")].map((n) => n.textContent),
      ).toEqual(
        halt === "left"
          ? ["done: ", "not marked done: ", "not marked done: ", "blocked: "]
          : ["done: ", "stopped: ", "pending: ", "blocked: "],
      );
      cleanup();
      setCatalog("ko", koCatalog);
      render(<PlanPanel plan={items} halt={halt} />);
      expect(screen.getByText("4개 중 1개를 완료로 표시하고 끝남")).toBeTruthy();
    },
  );

  it("reads as before when all is marked, or while the session is only paused", () => {
    const all = items.map((item) => ({ ...item, status: "completed" as const }));
    render(<PlanPanel plan={all} halt="left" />);
    expect(screen.getByText("4 of 4 done")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("4");
    cleanup();
    render(<PlanPanel plan={items} halt="paused" />);
    expect(screen.getByText("1 of 4 done")).toBeTruthy();
    expect(document.querySelector("[aria-current='step']")!.textContent).toContain("Add limits");
  });

  it("knows a plan the agent left by its done step after the plan's last change", () => {
    const at = (ms: number, extra: Partial<Step>) => step({ at: ms, ...extra });
    const plan = at(10, { kind: "plan", items });
    const done = at(20, { kind: "done", text: "npm test passes" });
    expect(planLeft([])).toBe(false);
    expect(planLeft([done])).toBe(false);
    expect(planLeft([plan])).toBe(false);
    expect(planLeft([plan, done])).toBe(true);
    // A later instruction that says nothing of the plan leaves it as it was.
    expect(planLeft([plan, done, at(30, { episode: 2, text: "Reading" })])).toBe(true);
    // An update of its items, or a plan of its own, is worked on again.
    expect(planLeft([plan, done, at(30, { episode: 2, items: [items[0]!] })])).toBe(false);
    expect(planLeft([plan, done, at(30, { episode: 2, kind: "plan", items })])).toBe(false);
    // The done step can mark items itself, and time counts, not the order in which they were stored.
    expect(planLeft([plan, at(20, { kind: "done", items: [items[0]!] })])).toBe(true);
    expect(planLeft([done, at(10, { kind: "plan", items })])).toBe(true);
    expect(planLeft([done, at(30, { kind: "plan", items })])).toBe(false);
  });
});

describe("the steps of an agent card", () => {
  it("shows Plan <n> of <m> with a bar and the newest steps", () => {
    const steps = [...fixture(), step({ kind: "done", text: "All done" })];
    render(<AgentSteps steps={steps} plan={items} tool="codex" />);
    expect(screen.getByText(sentence("Plan 1 of 4"))).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    // Three newest steps of four: the first (NEXT) is cut.
    expect(screen.queryByText("Start with the budget folder.")).toBeNull();
    expect(screen.getByText("All done")).toBeTruthy();
    expect(screen.getByText("Fact")).toBeTruthy();
    expect(screen.getByText("LEMON inference")).toBeTruthy();
  });

  it("says so without steps, and leaves out the plan line without a plan", () => {
    render(<AgentSteps steps={[]} plan={[]} />);
    expect(screen.getByText("No steps yet.")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("writes the card in Korean", () => {
    setCatalog("ko", koCatalog);
    render(<AgentSteps steps={fixture()} plan={items} />);
    expect(screen.getByText(sentence("계획 4개 중 1개"))).toBeTruthy();
  });

  it("lists the view's lines after the newest steps within the limit, and the view's content between the plan and the steps", () => {
    const steps = [...fixture(), step({ kind: "done", text: "All done" })];
    render(
      <AgentSteps
        steps={steps}
        plan={items}
        tool="codex"
        extra={[{ id: "check", kind: "verify", text: "npm test passed", provenance: "fact" }]}
      >
        <p>Now running npm test</p>
      </AgentSteps>,
    );
    const rows = Array.from(document.querySelectorAll(".lm-agent-list li"));
    // Three lines in all: the two newest steps, then the view's line.
    expect(rows.map((row) => row.textContent)).toEqual([
      "VERIFYnpm test failed (exit 1)Fact",
      "DONEAll doneAgent claim",
      "VERIFYnpm test passedFact",
    ]);
    const plan = document.querySelector(".lm-agent-plan")!;
    const now = screen.getByText("Now running npm test");
    const list = document.querySelector(".lm-agent-list")!;
    expect(plan.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(now.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();

    // A view's line alone is something to list: no "No steps yet."
    render(
      <AgentSteps
        steps={[]}
        plan={[]}
        extra={[{ id: "check", kind: "verify", text: "npm test passed", provenance: "fact" }]}
      />,
    );
    expect(screen.queryByText("No steps yet.")).toBeNull();
    expect(screen.getByText("npm test passed")).toBeTruthy();
  });

  it("lists the newest steps by their time, whatever the order the host stored them in", () => {
    const at = 5_000_000;
    // As a Run's agent leaves them: the approval is stated when its call ends, and FIXED is
    // concluded before the result it rests on is stated.
    const steps = [
      step({ kind: "verify", text: "npm test failed (exit 1)", at: at + 9000 }),
      step({ kind: "progress", text: "You approved Run npm test", at: at + 8000 }),
      step({
        kind: "fixed",
        text: "Fixed: npm test passes",
        at: at + 47_000,
        provenance: "inference",
        source: "rule:fixed",
        events: [4, 6, 9],
      }),
      step({
        kind: "verify",
        text: "npm test passed",
        at: at + 47_000,
        provenance: "fact",
        source: "event",
        events: [9],
      }),
      step({ kind: "decision", text: "Tried another way", at: at + 33_000 }),
    ];
    render(<AgentSteps steps={steps} plan={[]} limit={4} />);
    const kinds = Array.from(
      document.querySelectorAll(".lm-agent-list .lm-step-kind"),
      (kind) => kind.textContent,
    );
    expect(kinds).toEqual(["VERIFY", "DECISION", "VERIFY", "FIXED"]);
  });

  it("does not show a plan a newer plan replaced", () => {
    const old = step({ kind: "plan", text: "Old plan" });
    const next = step({ kind: "plan", text: "New plan", supersedes: old.id });
    render(<AgentSteps steps={[old, next]} plan={[]} />);
    expect(screen.queryByText("Old plan")).toBeNull();
    expect(screen.getByText("New plan")).toBeTruthy();
  });
});

describe("helpers", () => {
  it("takes the text from the host sentence before the agent's words", () => {
    expect(stepText({ text: "English", textCode: inferred })).toBe(
      "Looking through src/budget (3 files)",
    );
    expect(stepText({ text: "Own words", textCode: null })).toBe("Own words");
  });

  it("finds the rule of a source", () => {
    expect(ruleOf("rule:fixed")).toBe("fixed");
    expect(ruleOf("event")).toBeNull();
    expect(ruleOf("report_step")).toBeNull();
  });
});

describe("the catalogs", () => {
  it("have the same keys in English and Korean, and no key is empty", () => {
    const en = Object.keys(enCatalog).map((k) => k.replace(/#.*/, ""));
    const ko = Object.keys(koCatalog).map((k) => k.replace(/#.*/, ""));
    expect(new Set(ko)).toEqual(new Set(en));
    for (const value of [...Object.values(enCatalog), ...Object.values(koCatalog)]) {
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it("have a rule sentence for every rule the host has", () => {
    const rules = readFileSync(join(process.cwd(), "host", "src", "steps", "rules.rs"), "utf8");
    for (const [, name] of rules.matchAll(/"rule:([a-z-]+)"/g)) {
      expect(enCatalog).toHaveProperty(`steps.rule.${name}`);
      expect(koCatalog).toHaveProperty(`steps.rule.${name}`);
    }
  });
});
