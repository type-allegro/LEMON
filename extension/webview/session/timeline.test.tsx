// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { sentence as whole } from "../sentence";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

it("W8 groups instructions, steps, assumptions, diff and folded events", () => {
  const state = windowFixture();
  state.selected!.episodes.push({
    ...state.selected!.episodes[0]!,
    id: 15,
    via: "steer",
    instruction: null,
  });
  const { container, posted } = mountSession(state);
  expect(screen.getByText(/^Your prompt at/)).toBeTruthy();
  expect(screen.getByText(/^Your message at/)).toBeTruthy();
  expect(screen.getByText("Assumption, not confirmed")).toBeTruthy();
  expect(container.querySelector('[data-step="4"] .session-command-detail')?.textContent).toContain(
    "Exit 1",
  );
  expect(screen.getByText("EDITING NOW")).toBeTruthy();
  expect(container.querySelector("details.lm-step-events[open]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(posted).toContainEqual({
    type: "decide",
    host: "local",
    workspace: "expense-cli",
    id: 1,
    action: "confirm",
  });
  fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
  expect(container.querySelector(".session-episode")).toBeNull();
  expect(container.querySelectorAll("[data-event-seq]")).toHaveLength(
    state.selected!.events.length,
  );
});

it("names what an assumption is about before it asks to confirm it, unless the step says it", () => {
  const assumed = (words: { text?: string; key?: string; value?: string }) => {
    const state = windowFixture();
    const selected = state.selected!;
    const { text, ...decision } = words;
    selected.decisions = selected.decisions.map((one) => ({ ...one, ...decision }));
    const step = selected.steps.find((one) => one.kind === "decision")!;
    if (text) Object.assign(step, { text, textCode: null });
    const { container, unmount } = mountSession(state);
    const line = container.querySelector(".session-assumption")!.parentElement!;
    // The two buttons stand in one group (section 6.10).
    const said = [...line.querySelectorAll(":scope > span:not(.lm-together), button")].map(
      (part) => part.textContent,
    );
    const title = line.querySelector(".session-assumed")?.getAttribute("title") ?? null;
    unmount();
    return { said, title };
  };
  const asks = ["Confirm", "Change…"];
  // The step's sentence has the value alone.
  expect(assumed({ text: "The first line is the header row." }).said).toEqual([
    "Assumption, not confirmed",
    "Monthly reset: Local time",
    ...asks,
  ]);
  expect(assumed({ text: "Resets follow local time." }).said).toHaveLength(4);
  expect(assumed({ text: "Noted assumption: monthly reset = local time" })).toEqual({
    said: ["Assumption, not confirmed", ...asks],
    title: null,
  });
  // The agent's marks are no words; the tooltip has what it wrote.
  expect(assumed({ key: "`rounding`", value: "**cents**, half up" })).toEqual({
    said: ["Assumption, not confirmed", "rounding: cents, half up", ...asks],
    title: "`rounding`: **cents**, half up",
  });
});

it("S6 shows each episode's steps through StepList, the raw events folded under their step", () => {
  const state = windowFixture();
  const { container } = mountSession(state);
  const episode = container.querySelector(".session-episode") as HTMLElement;
  // The steps of the episode are StepList rows, in the order of section 6.4, with the EDITING NOW
  // row of the newest edit between FIXED and NEXT.
  const list = episode.querySelector("ol.lm-steps") as HTMLElement;
  expect(list).toBeTruthy();
  const kinds = Array.from(list.querySelectorAll(":scope > li")).map(
    (row) => row.getAttribute("data-kind") ?? (row.hasAttribute("data-editing") ? "editing" : null),
  );
  expect(kinds).toEqual([
    "plan",
    "hypothesis",
    "decision",
    "verify",
    "cause",
    "fixed",
    "editing",
    "next",
  ]);
  // Each step names who says so, in the words of section 6.4.
  const badge = (id: number) =>
    list.querySelector(`[data-step="${id}"] .lm-prov-label`)?.textContent;
  expect([badge(1), badge(4), badge(6)]).toEqual(["Agent claim", "Fact", "LEMON inference"]);
  // The read under the hypothesis: its details line, and the raw event folded under the step.
  const hypothesis = list.querySelector('[data-step="2"]') as HTMLElement;
  expect(hypothesis.textContent).toContain(
    "Read 5 files: ledger.ts, money.ts, add.ts, cli.ts, .env",
  );
  const fold = hypothesis.querySelector("details.lm-step-events") as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  expect(
    within(fold).getByText(whole("Read 5 files: ledger.ts, money.ts, add.ts, cli.ts, .env")),
  ).toBeTruthy();
  // An event of no step stays in the episode's own raw list.
  expect(list.querySelector('[data-step="5"] details.lm-step-events')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all events" }));
  expect(container.querySelector("ol.lm-steps")).toBeNull();
});

it("S6 EDITING NOW counts the edit's lines and numbers the diff the way the file does", () => {
  const { container } = mountSession(windowFixture());
  const row = container.querySelector("[data-editing]") as HTMLElement;
  expect(row.querySelector(".session-counts")?.textContent).toBe("+5 −1");
  expect(row.querySelector(".session-diff-head .session-meta")?.textContent).toBe(
    "add.ts · lines 27–33",
  );
  const numbers = Array.from(row.querySelectorAll(".session-diff-line")).map(
    (line) =>
      `${line.querySelector(".session-diff-number")?.textContent}${line.querySelector(".session-diff-sign")?.textContent}`,
  );
  expect(numbers).toEqual(["27 ", "28-", "28+", "29+", "30+", "31+", "32+", "33 "]);
  // The verify step's command reads its exit code, and no time: the host sent none.
  expect(container.querySelector('[data-step="4"] .session-command-detail')?.textContent).toContain(
    "Exit 1",
  );
  expect(container.querySelector('[data-step="4"] .session-command-detail time')).toBeNull();
  // The edit is that row, not one more raw event at the end of the episode.
  expect(container.querySelector(".session-episode > details.session-raw")).toBeNull();
});

describe("the row of the newest edit with what a host sends (section 6.4)", () => {
  type Shown = NonNullable<NonNullable<SessionWindowState["selected"]>["editingNow"]>;
  const open = (over: Partial<Shown>, change?: (state: SessionWindowState) => void) => {
    const state = windowFixture();
    state.selected!.editingNow = { ...state.selected!.editingNow!, ...over };
    change?.(state);
    const view = mountSession(state);
    const rows = Array.from(view.container.querySelectorAll<HTMLElement>("[data-editing]"));
    expect(rows).toHaveLength(1);
    return { ...view, row: rows[0]! };
  };
  const lines = (row: HTMLElement) =>
    Array.from(row.querySelectorAll(".session-diff-line"), (line) =>
      line.textContent!.replace(/\n$/, ""),
    );
  const head = (row: HTMLElement) => row.querySelector(".session-diff-head .session-meta")!;
  const buttons = (row: HTMLElement) =>
    Array.from(row.querySelectorAll("button"), (button) => button.textContent);

  it("says which lines come next where the edit changed several places", () => {
    const { row, language } = open({
      diff: "@@ -2,3 +2,3 @@\n a\n-b\n+c\n d\n@@ -40,1 +40,2 @@\n x\n+y\n@@ -90,2 +92,1 @@\n-p\n q\n",
      lines: [2, 92],
    });
    expect(lines(row)).toEqual([
      "lines 2–4",
      "2 a",
      "3-b",
      "3+c",
      "4 d",
      "lines 40–41",
      "40 x",
      "41+y",
      "line 92",
      "90-p",
      "92 q",
    ]);
    language("ko");
    expect(lines(row)[0]).toBe("2–4번 줄");
  });

  it("keeps a line of the file that looks like a head of a patch, and adds none at the end", () => {
    const { row } = open({
      diff: "@@ -1,3 +1,3 @@\n--- old comment\n-index 1\n+++i;\n+diff --git\n \n",
      lines: [1, 3],
    });
    expect(lines(row)).toEqual(["1--- old comment", "2-index 1", "1+++i;", "2+diff --git", "3 "]);
  });

  it("numbers no line of an imported edit, which has no version to compare or revert", () => {
    const { row } = open({ version: null, diff: "-old\n+new\n", lines: null });
    expect(head(row).textContent).toBe("add.ts");
    expect(lines(row)).toEqual(["-old", "+new"]);
    expect(buttons(row)).toEqual(["Open"]);
  });

  it("names one line as one", () => {
    const { row, language } = open({ diff: "@@ -7,1 +7,1 @@\n-a\n+b\n", lines: [7, 7] });
    expect(head(row).textContent).toBe("add.ts · line 7");
    language("ko");
    expect(head(row).textContent).toBe("add.ts · 7번 줄");
  });

  it("does not open a file that is gone, and says so", () => {
    const { row } = open({ deleted: true, diff: "@@ -1,1 +0,0 @@\n-a\n", lines: null });
    expect(head(row).textContent).toBe("add.ts · deleted");
    expect(buttons(row)).toEqual(["Diff", "Revert this edit"]);
  });

  it("says why there are no lines, or not all", () => {
    const note = (over: Partial<Shown>) => {
      const view = open(over);
      const text = view.row.querySelector(".session-diff-note")?.textContent;
      const pre = view.row.querySelector("pre");
      view.unmount();
      return [text, pre !== null];
    };
    expect(note({ diff: null, lines: null })).toEqual([
      "No lines to show: LEMON has no text of this file from before or after this edit.",
      false,
    ]);
    expect(note({ diff: "", lines: null })).toEqual([
      "No line differences between stored versions.",
      false,
    ]);
    expect(note({ more: 12 })).toEqual(["12 more lines are not shown here.", true]);
    expect(note({})).toEqual([undefined, true]);
  });

  it("offers no revert the host refuses, and says why", () => {
    const { row } = open({
      revertable: {
        code: "changes.revertable.noVersion",
        args: {},
        text: "LEMON did not record this file's content before the change.",
      },
    });
    expect(buttons(row)).toEqual(["Open", "Diff"]);
    expect(row.querySelector(".session-diff-head")!.getAttribute("title")).toBe(
      "LEMON did not record this file's content before the change.",
    );
  });

  it("reverts exactly the edit it shows", () => {
    const { row, posted } = open({ event: 5 });
    fireEvent.click(within(row).getByRole("button", { name: "Revert this edit" }));
    expect(posted).toContainEqual({
      type: "revertPreview",
      host: "local",
      workspace: "expense-cli",
      target: { kind: "edit", event: 5 },
    });
  });

  it("reads EDITED after it, with its lines while the session runs and without them after", () => {
    const { row, unmount } = open({ now: false });
    expect(row.querySelector(".lm-step-kind")?.textContent).toBe("EDITED");
    expect(row.getAttribute("data-editing")).toBe("done");
    expect(row.querySelector("pre")).toBeTruthy();
    unmount();
    const idle = open({ now: false, live: false });
    expect(idle.row.querySelector(".lm-step-kind")?.textContent).toBe("EDITED");
    expect(idle.row.querySelector("pre")).toBeNull();
    expect(buttons(idle.row)).toEqual(["Open", "Diff", "Revert this edit"]);
  });

  it("stands in the episode of its edit, once, also when a newer one began", () => {
    const { container, row } = open({ now: false }, (state) => {
      const selected = state.selected!;
      selected.episodes.push({ ...selected.episodes[0]!, id: 15, number: 15, via: "steer" });
    });
    const episodes = Array.from(container.querySelectorAll(".session-episode"));
    expect(episodes.map((episode) => episode.contains(row))).toEqual([true, false]);
    expect(container.querySelectorAll('[data-event-seq="5"]')).toHaveLength(1);
  });

  it("stands there at its own time when its event is older than the ones loaded", () => {
    const { row } = open({ now: false }, (state) => {
      state.selected!.events = state.selected!.events.filter(({ id }) => id !== 5);
    });
    expect(row.querySelector("time")?.textContent).toBe("06:02");
    expect(row.querySelector(".session-counts")?.textContent).toBe("+5 −1");
  });
});

/** The newest event seq a visible row names: nothing inside a fold that is shut counts. */
function paintedSeqs(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-event-seq]"))
    .filter((node) => {
      for (let up = node.parentElement; up; up = up.parentElement) {
        if (up instanceof HTMLDetailsElement && !up.open && !node.closest("summary")) return false;
      }
      return true;
    })
    .map((node) => Number(node.dataset.eventSeq));
}

it("E2 every event of a driven session reaches a visible row, under a step or before its step", () => {
  // The host makes a fact step of each edit of a driven session (S6); a newer edit has no step yet.
  const state = windowFixture();
  const selected = state.selected!;
  const edit = selected.events[4]!;
  const edits = Array.from({ length: 5 }, (_, index) => ({
    ...edit,
    id: 10 + index,
    seq: 10 + index,
    at: edit.at + 1000 + index * 200,
    step: index < 4 ? 20 + index : null,
  }));
  selected.events = [selected.events[0]!, ...edits];
  selected.steps = edits.slice(0, 4).map((event, index) => ({
    ...selected.steps[3]!,
    id: 20 + index,
    kind: "progress",
    at: event.at,
    text: `Edited e2-${index}.txt`,
    events: [],
  }));
  selected.editingNow = null;
  const { container } = mountSession(state);
  const painted = paintedSeqs(container);
  for (const event of edits)
    expect(
      painted.some((seq) => seq >= event.seq),
      `seq ${event.seq}`,
    ).toBe(true);
  // The step's own folded rows stay shut.
  expect(container.querySelector("details.lm-step-events[open]")).toBeNull();
  expect(Math.max(...painted)).toBe(14);
});

it("DF8 shows the short note summary and reveals the complete command on demand", () => {
  const state = windowFixture();
  const selected = state.selected!;
  const old = selected.events[3]!;
  if (old.detail.kind !== "command") throw new Error("The fixture requires a command.");
  const command = 'lemon note --key "monthly reset" --value "local time"';
  selected.events = [
    {
      ...old,
      summary: "Noted monthly reset = local time",
      summaryCode: null,
      detail: { ...old.detail, command },
    },
  ];
  selected.steps = [];
  selected.editingNow = null;
  mountSession(state);
  expect(screen.getByText("Noted monthly reset = local time")).toBeTruthy();
  const toggle = screen.getByText("Show command");
  const disclosure = toggle.closest("details");
  expect(disclosure?.open).toBe(false);
  fireEvent.click(toggle);
  expect(disclosure?.open).toBe(true);
  expect(disclosure?.querySelector("pre")?.textContent).toBe(command);
});

it("DF3 DF4 DF8 a command summary reads '1 line' for one line and 'n lines' otherwise, in English and Korean", () => {
  const state = windowFixture();
  const selected = state.selected!;
  const old = selected.events[3]!;
  if (old.detail.kind !== "command") throw new Error("The fixture requires a command.");
  // What the host sends: the code of the one-line sentence has no `lines`, the others have it.
  const sentence = (
    code: string,
    args: Record<string, string | number>,
    text: string,
    seq: number,
  ) => ({
    ...old,
    id: old.id + seq,
    seq: old.seq + seq,
    summary: text,
    summaryCode: { code, args: { ...args, count: 0 }, text },
  });
  selected.events = [
    sentence(
      "summary.command.heredocOne",
      { path: "a.txt" },
      "Wrote a.txt with a heredoc (1 line)",
      1,
    ),
    sentence(
      "summary.command.heredoc",
      { path: "b.txt", lines: 3 },
      "Wrote b.txt with a heredoc (3 lines)",
      2,
    ),
    sentence(
      "summary.command.heredocAppendOne",
      { path: "c.log" },
      "Appended to c.log with a heredoc (1 line)",
      3,
    ),
    sentence(
      "summary.command.scriptFirstOne",
      { language: "Node", first: "process.exit(3)" },
      "Ran a Node script (1 line): process.exit(3)",
      4,
    ),
    sentence(
      "summary.command.scriptFirst",
      { language: "Python", lines: 2, first: "import os" },
      "Ran a Python script (2 lines): import os",
      5,
    ),
    sentence("summary.command.scriptOne", { language: "Ruby" }, "Ran a Ruby script (1 line)", 6),
    sentence(
      "summary.command.script",
      { language: "Perl", lines: 4 },
      "Ran a Perl script (4 lines)",
      7,
    ),
  ];
  selected.steps = [];
  selected.editingNow = null;
  const page = mountSession(state);
  const rows = () =>
    [...page.container.querySelectorAll("[data-event-seq] strong")].map((row) => row.textContent);
  const english = [
    "Wrote a.txt with a heredoc (1 line)",
    "Wrote b.txt with a heredoc (3 lines)",
    "Appended to c.log with a heredoc (1 line)",
    "Ran a Node script (1 line): process.exit(3)",
    "Ran a Python script (2 lines): import os",
    "Ran a Ruby script (1 line)",
    "Ran a Perl script (4 lines)",
  ];
  for (const text of english) expect(screen.getByText(whole(text))).toBeTruthy();
  expect(rows().join("\n")).not.toMatch(/\b1 lines\b/);
  page.language("ko");
  const korean = [
    "a.txt에 히어독으로 작성 (1줄)",
    "b.txt에 히어독으로 작성 (3줄)",
    "c.log에 히어독으로 추가 (1줄)",
    "Node 스크립트 실행 (1줄): process.exit(3)",
    "Python 스크립트 실행 (2줄): import os",
    "Ruby 스크립트 실행 (1줄)",
    "Perl 스크립트 실행 (4줄)",
  ];
  for (const text of korean) expect(screen.getByText(text)).toBeTruthy();
});

it("a person session shows its edits by episode title, with no agent controls and a new-task composer", () => {
  const state = windowFixture();
  const selected = state.selected!;
  selected.session = {
    ...selected.session,
    actor: "person",
    tool: "person",
    title: "Your edits",
    control: null,
    process: null,
    model: null,
  };
  selected.episodes = [
    {
      ...selected.episodes[0]!,
      actor: "person",
      title: "Your edits",
      instruction: null,
      via: null,
    },
  ];
  selected.events = selected.events
    .filter((event) => event.detail.kind !== "prompt")
    .map((event) => ({ ...event, episode: selected.episodes[0]!.id, actor: "person" as const }));
  selected.steps = [];
  selected.approvals = [];
  selected.questions = [];
  selected.editingNow = null;
  state.composer.mode = "newTask";
  const { container } = mountSession(state);
  expect(screen.getByText(/^Your edits at/)).toBeTruthy();
  expect(screen.queryByText(/^Your prompt at/)).toBeNull();
  const header = within(container.querySelector(".session-live-header") as HTMLElement);
  expect(header.queryByRole("checkbox", { name: "Follow files" })).toBeNull();
  expect(header.queryByRole("button", { name: /^Pause/ })).toBeNull();
  expect(header.queryByRole("button", { name: /^Resume/ })).toBeNull();
  expect(screen.queryByRole("radio", { name: /^Message/ })).toBeNull();
  expect(screen.getByRole("button", { name: /^Start/ })).toBeTruthy();
});
