// @vitest-environment jsdom
// Nothing says the same twice, and one thing is said one way (docs/extension.md sections 6.4 and
// 9.4; design audit 8): FIXED, a read, a time too short to say, LEMON's own words in quotes, WHY as
// the timeline, and in WHERE only the paths as code.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Coded, JournalEvent } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import type { Approval, Step } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const coded = (code: string, args: Coded["args"], text: string): Coded => ({ code, args, text });

const row = (container: HTMLElement, step: number) =>
  container.querySelector(`[data-step="${step}"]`) as HTMLElement;

/** The line of the strip under `DOING`, `WHY` or `WHERE`. */
const line = (container: HTMLElement, index: number) =>
  container.querySelectorAll(".session-now dd")[index] as HTMLElement;

/** The fixture with a command of its own as the only event of its newest `VERIFY`. */
function ran(durationMs: number | null): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  selected.events = selected.events.map((event) =>
    event.detail.kind === "command"
      ? ({ ...event, detail: { ...event.detail, exitCode: 3, durationMs } } as JournalEvent)
      : event,
  );
  return state;
}

describe("P2-5: FIXED says once what is fixed", () => {
  it("in English and Korean, without a dash", () => {
    const { container, language } = mountSession(windowFixture());
    const fixed = container.querySelector('.lm-step[data-kind="fixed"]')!;
    expect(fixed.querySelector(".lm-step-kind")!.textContent).toBe("FIXED");
    expect(fixed.textContent).toContain(
      "npm test passes after editing 1 file (src/budget/limits.ts)",
    );
    expect(fixed.textContent).not.toContain("Fixed:");
    language("ko");
    const korean = container.querySelector('.lm-step[data-kind="fixed"]')!;
    expect(korean.textContent).toContain("파일 1개를 고친 뒤 npm test 통과 (src/budget/limits.ts)");
    expect(korean.textContent).not.toMatch(/수정 완료|—/);
  });
});

describe("P2-13: how long a command ran", () => {
  const under = (ms: number | null) => {
    const { container, unmount } = mountSession(ran(ms));
    const said = container.querySelector(".session-command-detail")!.textContent!;
    unmount();
    return said;
  };
  it("is left out when it would read 0.0 s", () => {
    expect(under(40)).toMatch(/^Exit 3·Output/);
    expect(under(99)).toMatch(/^Exit 3·Output/);
    expect(under(100)).toMatch(/^Exit 3·0\.1 s·Output/);
    expect(under(null)).toMatch(/^Exit 3·Output/);
  });
});

describe("P2-19: a read in the list of all events", () => {
  it("is one line with its files", () => {
    const { container } = mountSession(windowFixture());
    fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
    const reads = [...container.querySelectorAll(".session-events > li")].filter((li) =>
      li.querySelector(".codicon-go-to-file"),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const li of reads) expect(li.textContent!.match(/Read /g)).toHaveLength(1);
    expect(reads[0]!.textContent).toContain(
      "Read 5 files: ledger.ts, money.ts, add.ts, cli.ts, .env",
    );
    // The whole paths are in the tooltip.
    expect(reads[0]!.querySelector("[title]")!.getAttribute("title")).toContain("/ledger.ts\n");
  });
});

describe("P2-17: what LEMON asked again is quoted", () => {
  it("in English and Korean", () => {
    const state = windowFixture();
    const selected = state.selected!;
    const asked = "node --test failed with exit 1.";
    const base = selected.steps[0]!;
    selected.steps = [
      ...selected.steps,
      {
        ...base,
        id: 90,
        seq: 90,
        kind: "progress",
        provenance: "fact",
        events: [],
        items: [],
        text: `LEMON asked again: ${asked}`,
        textCode: coded("steps.fact.lemonAsked", { text: asked }, `LEMON asked again: ${asked}`),
      } as Step,
    ];
    const { container, language } = mountSession(state);
    expect(row(container, 90).textContent).toContain(`LEMON asked again: “${asked}”`);
    language("ko");
    expect(row(container, 90).textContent).toContain(`LEMON이 다시 요청함: “${asked}”`);
  });
});

describe("P2-34: WHY reads as the timeline", () => {
  /** A session that tried another way after a declined command, and says so in WHY. */
  function retried(): SessionWindowState {
    const state = windowFixture();
    const selected = state.selected!;
    const title = coded("approval.title.run", { command: "node --version" }, "Run node --version");
    const text = `Tried another way after you declined ${title.text}`;
    const retry = coded("steps.retry", { title: title.text }, text);
    const base = selected.steps[0]!;
    selected.approvals = [
      { ...selected.approvals[0]!, id: "gone", state: "denied", title } as Approval,
    ];
    selected.steps = [
      ...selected.steps,
      { ...base, id: 91, seq: 91, kind: "progress", events: [], items: [], text, textCode: retry },
    ];
    const now = selected.session.now!;
    selected.session.now = {
      ...now,
      why: { ...now.why!, step: 91, provenance: "inference", text: retry },
    };
    return state;
  }

  it("the declined request as words of the sentence, in both languages", () => {
    const { container, language } = mountSession(retried());
    const words = "Tried another way after you declined to run node --version";
    expect(row(container, 91).textContent).toContain(words);
    expect(line(container, 1).textContent).toBe(words);
    expect(line(container, 1).querySelector("[title]")!.getAttribute("title")).toBe(words);
    language("ko");
    const korean = line(container, 1).textContent!;
    expect(korean).toContain("node --version");
    expect(korean).not.toContain("Run ");
    expect(row(container, 91).textContent).toContain(korean);
  });

  it("also when the step itself is not loaded", () => {
    const state = retried();
    state.selected!.steps = state.selected!.steps.filter(({ id }) => id !== 91);
    const { container } = mountSession(state);
    expect(line(container, 1).textContent).toBe(
      "Tried another way after you declined to run node --version",
    );
  });
});

describe("P2-6: in WHERE only the paths are code", () => {
  it("the words around them are text, in both languages", () => {
    const { container, language } = mountSession(windowFixture());
    const codes = () => [...line(container, 2).querySelectorAll("code")].map((c) => c.textContent);
    expect(line(container, 2).textContent).toMatch(
      /^src\/commands\/add\.ts now imports src\/budget\/limits\.ts/,
    );
    expect(codes()).toEqual(["src/commands/add.ts", "src/budget/limits.ts"]);
    language("ko");
    // The particle follows the path it was chosen for, outside the code.
    expect(line(container, 2).textContent).toMatch(
      /^src\/commands\/add\.ts[이가] 이제 src\/budget\/limits\.ts[을를] 가져옵니다/,
    );
    expect(codes()).toEqual(["src/commands/add.ts", "src/budget/limits.ts"]);
  });

  it("a path alone is code", () => {
    const state = windowFixture();
    const now = state.selected!.session.now!;
    state.selected!.session.now = { ...now, where: { ...now.where!, adds: null } } as typeof now;
    const { container } = mountSession(state);
    expect(line(container, 2).querySelector("code")!.textContent).toBe("src/commands/add.ts");
  });
});
