// @vitest-environment jsdom
// Side panel rows a person can tell apart (docs/extension.md sections 12.7 and 12.8): two sessions
// of one agent doing the same thing at a node, and two episodes with the same prompt, are one row
// each with a link to every episode, not two identical rows.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowNodeResult } from "../../src/shared/flow";
import { tc } from "../l10n";
import { MapTabPage } from "./MapTabPage";
import { tcWhole } from "./overlays";
import { groupRows, overlayRowKey } from "./SidePanel";
import { budgetNodeResult, loadMapCatalog, makeApi, makeBus, makeTabState } from "./testFixtures";

afterEach(cleanup);

const PROMPT = "Add a monthly budget cap warning to report and storage.";

/**
 * The budget module with two Claude Code sessions (30 and 31, episodes #8 and #9 with IDs 108 and
 * 109) editing the same file. IDs, numbers and sessions differ so a link cannot mix them up.
 */
function twoSessions(): FlowNodeResult {
  const base = budgetNodeResult();
  const editing = (session: number, episode: number) => ({
    kind: "editing" as const,
    tool: "claude-code",
    session,
    episode,
    text: {
      code: "flow.overlay.editing",
      args: { tool: "Claude Code", path: "budget/limits.ts" },
      text: "Claude Code editing budget/limits.ts",
    },
    at: null,
  });
  const episode = base.why.episodes[0]!;
  return {
    ...base,
    overlays: [
      editing(31, 109),
      editing(30, 108),
      { ...base.overlays[0]!, session: 31, episode: 109 },
    ],
    why: {
      ...base.why,
      episodes: [
        { ...episode, id: 109, number: 9, session: 31, title: PROMPT },
        { ...episode, id: 108, number: 8, session: 30, title: PROMPT },
        { ...episode, id: 107, number: 7, session: 29, title: "Rename the report command." },
      ],
    },
  };
}

function renderPanel(node: FlowNodeResult) {
  loadMapCatalog("en");
  const api = makeApi();
  render(
    <MapTabPage
      language="en"
      state={makeTabState({ node })}
      api={api}
      subscribe={makeBus().subscribe}
    />,
  );
  return api;
}

describe("side panel rows (sections 12.7, 12.8)", () => {
  it("shows one editing row for two sessions of the same agent on the same file, with both episodes", () => {
    const api = renderPanel(twoSessions());
    const panel = screen.getByRole("complementary");
    const rows = [...panel.querySelectorAll(".lm-p-now")];
    expect(
      rows.filter((r) => r.textContent?.includes("Claude Code editing budget/limits.ts")),
    ).toHaveLength(1);
    // A different action of the same agent on another file stays its own row, without links.
    const reading = rows.find((r) => r.textContent?.includes("Claude Code read limits.ts"));
    expect(reading?.querySelectorAll("button")).toHaveLength(0);
    const editingRow = rows.find((r) => r.textContent?.includes("editing"))!;
    const buttons = [...editingRow.querySelectorAll("button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Open episode #9",
      "Open episode #8",
    ]);
    // On screen the two links share one label (G8-DESIGN-3 P2-8).
    expect(buttons.map((b) => b.textContent)).toEqual(["#9", "#8"]);
    expect(editingRow.textContent).toContain("Episodes");
    fireEvent.click([...editingRow.querySelectorAll("button")][1]!);
    expect(api.posted).toContainEqual({
      type: "select",
      host: "local",
      session: 30,
      target: { episode: 108 },
    });
  });

  it("shows one reading row for two sessions that read the same file at different times, the newest first", () => {
    const node = twoSessions();
    const reading = (session: number, episode: number, minute: number) => ({
      kind: "reading" as const,
      tool: "claude-code",
      session,
      episode,
      text: {
        code: "flow.overlay.reading",
        args: {
          tool: "Claude Code",
          path: "budget/limits.ts",
          time: new Date(2026, 11, 20, 17, minute).getTime(),
        },
        text: "Claude Code read budget/limits.ts",
      },
      at: null,
    });
    const newest = reading(31, 109, 54);
    const older = reading(30, 108, 53);
    node.overlays = [newest, older];
    renderPanel(node);
    const rows = [...screen.getByRole("complementary").querySelectorAll(".lm-p-now")];
    expect(rows).toHaveLength(1);
    expect(tc(newest.text)).not.toBe(tc(older.text));
    // The time stays on one line (G8-DESIGN-2 P2-8): its spaces are no-break spaces.
    expect(rows[0]!.textContent).toContain(tcWhole(newest.text));
    expect(rows[0]!.textContent).not.toContain(tcWhole(older.text));
    expect(
      [...rows[0]!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Open episode #9", "Open episode #8"]);
  });

  it("keeps rows of different files, actions or Runs apart", () => {
    const row = (kind: "editing" | "run", path: string, run?: number) => ({
      kind,
      tool: "codex",
      session: 1,
      episode: 1,
      text: {
        code: "c",
        args: run ? { run, path } : ({ path } as Record<string, string>),
        text: path,
      },
      at: null,
    });
    const keys = [
      row("editing", "a.ts"),
      row("editing", "b.ts"),
      row("run", "a.ts", 7),
      row("run", "a.ts", 8),
    ].map(overlayRowKey);
    expect(new Set(keys).size).toBe(4);
  });

  it("leaves out an episode whose number the panel does not know instead of guessing it", () => {
    const node = twoSessions();
    node.overlays[1] = { ...node.overlays[1]!, episode: 999 };
    renderPanel(node);
    const row = [...screen.getByRole("complementary").querySelectorAll(".lm-p-now")].find((r) =>
      r.textContent?.includes("editing"),
    )!;
    expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Open episode #9",
    ]);
  });

  it("keeps the prompt an agent gave its sub-agent apart from the person's", () => {
    const node = twoSessions();
    node.why.episodes[1] = { ...node.why.episodes[1]!, subagent: true };
    renderPanel(node);
    expect(screen.getAllByText(`Your prompt: “${PROMPT}”`)).toHaveLength(1);
    expect(screen.getAllByText(`Prompt to the sub-agent: “${PROMPT}”`)).toHaveLength(1);
  });

  it("shows a prompt shared by two episodes once, with a link to each episode", () => {
    const api = renderPanel(twoSessions());
    expect(screen.getAllByText(`Your prompt: “${PROMPT}”`)).toHaveLength(1);
    expect(screen.getAllByText("Your prompt: “Rename the report command.”")).toHaveLength(1);
    // Each link selects the session of its episode (section 23 `select` takes a session).
    const why = screen.getByText(`Your prompt: “${PROMPT}”`).parentElement!;
    fireEvent.click(within(why).getByRole("button", { name: "Open episode #8" }));
    expect(api.posted).toContainEqual({
      type: "select",
      host: "local",
      session: 30,
      target: { episode: 108 },
    });
    for (const n of [9, 8, 7]) {
      expect(screen.getAllByRole("button", { name: `Open episode #${n}` }).length).toBeGreaterThan(
        0,
      );
    }
  });

  it("groups by key and keeps the first appearance order", () => {
    expect(groupRows(["b1", "a1", "b2", "c1", "a2"], (s) => s[0]!)).toEqual([
      ["b1", "b2"],
      ["a1", "a2"],
      ["c1"],
    ]);
  });
});
