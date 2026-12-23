// @vitest-environment jsdom
// The side panel of the Project Map (docs/extension.md sections 6.10 and 12.8; G8-DESIGN-1 P2-8
// and P2-9): a section with nothing to list says so in a sentence, a cluster does not list its
// unchanged files, and the person's own saves read as saves, not as a prompt.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FlowNodeResult } from "../../src/shared/flow";
import type { Episode } from "../../src/shared/journal";
import { MapTabPage } from "./MapTabPage";
import {
  budgetNodeResult,
  clusteredGraph,
  loadMapCatalog,
  makeApi,
  makeBus,
  makeNode,
  makeTabState,
  NOW,
} from "./testFixtures";

afterEach(cleanup);

function renderPanel(node: FlowNodeResult, language: "en" | "ko" = "en", clustered = false) {
  loadMapCatalog(language);
  render(
    <MapTabPage
      language={language}
      state={makeTabState({
        node,
        selected: node.node.id,
        ...(clustered ? { graph: clusteredGraph(false) } : {}),
      })}
      api={makeApi()}
      subscribe={makeBus().subscribe}
    />,
  );
  return screen.getByRole("complementary");
}

/** The text of the panel section whose head says `title`. */
function section(panel: HTMLElement, title: RegExp): HTMLElement {
  const head = [...panel.querySelectorAll(".lm-sec-h")].find((h) => title.test(h.textContent!))!;
  return head.closest("section")!;
}

const fileNode = (changes: FlowNodeResult["changes"] = []): FlowNodeResult => ({
  ...budgetNodeResult(),
  node: makeNode({
    id: "f:src/budget/alerts.ts",
    level: "file",
    path: "src/budget/alerts.ts",
    name: "alerts.ts",
  }),
  files: ["src/budget/alerts.ts"],
  changes,
});

const clusterNode = (changes: FlowNodeResult["changes"] = []): FlowNodeResult => ({
  ...budgetNodeResult(),
  node: makeNode({
    id: "c:packages/ledger/",
    level: "cluster",
    path: "packages/ledger",
    name: "packages/ledger",
    files: 540,
    modules: 8,
    openable: true,
  }),
  files: Array.from({ length: 9 }, (_, i) => `packages/ledger/mod_${i}.js`),
  changes,
});

describe("P2-8: CHANGES and IMPACT say when they have nothing to list", () => {
  it("says a file has no change instead of leaving CHANGES empty", () => {
    const panel = renderPanel(fileNode());
    const changes = section(panel, /^Changes/);
    // Within the toolbar's activity window, the last hour here (G8-DESIGN-5 N5-P2-32).
    expect(changes.querySelector("p")?.textContent).toBe(
      "No change recorded here in the last hour.",
    );
    expect(changes.querySelector("ul")).toBeNull();
  });

  it("does not list a cluster's unchanged files: one sentence, not six No change rows", () => {
    const panel = renderPanel(clusterNode(), "en", true);
    const changes = section(panel, /^Changes/);
    expect(changes.textContent).toContain("No change recorded here in the last hour.");
    expect(changes.textContent).not.toContain("No change in the last hour");
    expect(changes.querySelectorAll("li")).toHaveLength(0);
    // With a change, the cluster lists that change only.
    cleanup();
    const changed = renderPanel(clusterNode([budgetNodeResult().changes[0]!]), "en", true);
    expect(section(changed, /^Changes/).querySelectorAll("li")).toHaveLength(1);
  });

  it("still lists a module's other files beside its changes (map-modules-*.png)", () => {
    const panel = renderPanel(budgetNodeResult());
    const rows = [...section(panel, /^Changes/).querySelectorAll("li")].map((li) => li.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toBe("alerts.tsNo change in the last hour");
  });

  it("says what a change reaches when no command, entry point or test is reached", () => {
    const base = budgetNodeResult();
    const quiet = { ...base.impact!, commands: [], entries: [], tests: [], run: [] };
    let panel = renderPanel({ ...base, impact: quiet });
    expect(section(panel, /^Impact/).querySelector("p")?.textContent).toBe(
      "A change here can reach 1 file, which is not an entry point or a test.",
    );
    cleanup();
    panel = renderPanel({
      ...base,
      impact: { ...quiet, files: [...quiet.files, { path: "src/io/csv.ts", distance: 2 }] },
    });
    expect(section(panel, /^Impact/).querySelector("p")?.textContent).toBe(
      "A change here can reach 2 files; none is an entry point or a test.",
    );
    cleanup();
    panel = renderPanel({ ...base, impact: { ...quiet, files: [], modules: [] } });
    expect(section(panel, /^Impact/).querySelector("p")?.textContent).toBe(
      "No other file in the map uses this code, so a change here reaches no other file.",
    );
    cleanup();
    panel = renderPanel({ ...base, impact: null });
    expect(section(panel, /^Impact/).querySelector("p")?.textContent).toBe(
      "No downstream impact found statically.",
    );
  });

  it("does not say that nothing uses the code while an import not drawn may", () => {
    const base = budgetNodeResult();
    const quiet = { ...base.impact!, commands: [], entries: [], tests: [], run: [] };
    const texts = (panel: HTMLElement) =>
      [...section(panel, /^(Impact|영향 범위)/).querySelectorAll("p")].map((p) => p.textContent);
    const maybe = ["web/src/App.tsx", "web/src/main.tsx"];
    let panel = renderPanel({ ...base, impact: { ...quiet, files: [], modules: [], maybe } });
    expect(texts(panel)).toEqual([
      "A change here may reach web/src/App.tsx, web/src/main.tsx, through an import LEMON could not draw.",
    ]);
    cleanup();
    // What is known stays beside it, and a long list is cut.
    const many = [...maybe, "web/src/a.ts", "web/src/b.ts", "web/src/c.ts"];
    panel = renderPanel({ ...base, impact: { ...quiet, maybe: many } });
    expect(texts(panel)).toEqual([
      "A change here can reach 1 file, which is not an entry point or a test.",
      "A change here may reach web/src/App.tsx, web/src/main.tsx, web/src/a.ts and 2 more, through an import LEMON could not draw.",
    ]);
    cleanup();
    panel = renderPanel({ ...base, impact: { ...quiet, files: [], modules: [], maybe } }, "ko");
    expect(texts(panel)).toEqual([
      "여기를 바꾸면 LEMON이 그리지 못한 import를 거쳐 web/src/App.tsx, web/src/main.tsx에 닿을 수도 있습니다.",
    ]);
  });

  it("writes the empty sentences in Korean", () => {
    const base = budgetNodeResult();
    const panel = renderPanel(
      {
        ...fileNode(),
        impact: { ...base.impact!, commands: [], entries: [], tests: [], run: [] },
      },
      "ko",
    );
    expect(panel.textContent).toContain("최근 1시간 동안 여기에 기록된 변경이 없습니다.");
    expect(panel.textContent).toContain(
      // Korean plural rules have one form, `other`, for every count.
      "여기를 바꾸면 파일 1개에 닿을 수 있지만, 그중 진입점이나 테스트는 없습니다.",
    );
  });
});

describe("P2-9: the person's saves in WHY", () => {
  const personEpisode = (id: number, number: number): Episode => ({
    id,
    number,
    workspace: "ws-expense",
    session: 40,
    actor: "person",
    title: "Your edits",
    instruction: null,
    via: null,
    state: "done",
    started: NOW - 600_000,
    ended: NOW - 300_000,
    counts: { edits: 2, commands: 0, failures: 0 },
    verification: { state: "none", checks: [] },
    seq: 40,
  });
  const savedBy = (episode: number, path: string): FlowNodeResult["changes"][number] => ({
    ...budgetNodeResult().changes[0]!,
    path,
    edits: [
      {
        event: 90,
        at: NOW - 400_000,
        actor: "person",
        tool: "person",
        session: 40,
        episode,
        number: 3,
        step: null,
        instruction: null,
        via: null,
        confidence: null,
        added: 2,
        removed: 1,
        version: 120,
        revertable: true,
      },
    ],
  });
  const withPerson = (changes: FlowNodeResult["changes"]): FlowNodeResult => {
    const base = budgetNodeResult();
    return {
      ...base,
      changes,
      why: { ...base.why, episodes: [personEpisode(303, 3), ...base.why.episodes] },
    };
  };

  it("says which files the person saved in VS Code, never Your prompt: “Your edits”", () => {
    const panel = renderPanel(withPerson([savedBy(303, "src/budget/limits.ts")]));
    const why = section(panel, /^Why/);
    expect(why.textContent).not.toContain("Your edits");
    const saved = within(why).getByText("You saved limits.ts in VS Code");
    // A save LEMON recorded is a fact; its link opens the person's session.
    const row = saved.parentElement!;
    expect(row.textContent).toContain("Fact");
    expect(within(row).getByRole("button", { name: "Open episode #3" })).toBeTruthy();
    // The agent's prompt keeps its own sentence.
    expect(why.textContent).toContain(
      "Your prompt: “warn me when a category goes over its monthly limit”",
    );
  });

  it("counts more saved files, and says files here when the changes name none", () => {
    let panel = renderPanel(
      withPerson([savedBy(303, "src/budget/limits.ts"), savedBy(303, "src/budget/alerts.ts")]),
    );
    expect(section(panel, /^Why/).textContent).toContain(
      "You saved limits.ts and 1 more file in VS Code",
    );
    cleanup();
    panel = renderPanel(withPerson([savedBy(999, "src/budget/limits.ts")]));
    expect(section(panel, /^Why/).textContent).toContain("You saved files here in VS Code");
  });

  it("writes the person's save in Korean with the right particle", () => {
    const panel = renderPanel(withPerson([savedBy(303, "src/budget/limits.ts")]), "ko");
    expect(section(panel, /^이유/).textContent).toContain("VS Code에서 limits.ts를 저장했습니다");
  });

  it("shows an episode without a prompt, such as a day of commits, by its title", () => {
    const base = budgetNodeResult();
    const commits: Episode = {
      ...personEpisode(500, 5),
      actor: "git",
      title: "Commits of Dec 20",
    };
    const panel = renderPanel({ ...base, why: { ...base.why, episodes: [commits] } });
    const why = section(panel, /^Why/);
    expect(within(why).getByText("Commits of Dec 20")).toBeTruthy();
    expect(why.textContent).not.toContain("Your prompt: “Commits of Dec 20”");
  });

  it("tells a save, a revert and a commit made outside apart, each in a row of its own", () => {
    const base = budgetNodeResult();
    const episodes = [
      personEpisode(303, 3),
      { ...personEpisode(304, 4), title: "Revert #14" },
      { ...personEpisode(305, 5), actor: "git" as const, title: "Commits" },
    ];
    const result: FlowNodeResult = {
      ...base,
      changes: [savedBy(303, "src/budget/limits.ts"), savedBy(304, "src/budget/alerts.ts")],
      why: { ...base.why, episodes },
    };
    const rows = (panel: HTMLElement, heading: RegExp, numbers: string[]) =>
      numbers.map((name) => {
        const link = within(section(panel, heading)).getByRole("button", { name });
        return link.closest(".lm-p-list")!.querySelector("p")!.textContent;
      });
    const names = ["Open episode #3", "Open episode #4", "Open episode #5"];
    expect(rows(renderPanel(result), /^Why/, names)).toEqual([
      "You saved limits.ts in VS Code",
      "You reverted alerts.ts",
      "Commits",
    ]);
    cleanup();
    const korean = ["에피소드 #3 열기", "에피소드 #4 열기", "에피소드 #5 열기"];
    expect(rows(renderPanel(result, "ko"), /^이유/, korean)).toEqual([
      "VS Code에서 limits.ts를 저장했습니다",
      "alerts.ts를 되돌렸습니다",
      "커밋",
    ]);
  });

  it("says the host's own titles in Korean, and a prompt without its Markdown", () => {
    const base = budgetNodeResult();
    const row = (number: number, over: Partial<Episode>): Episode => ({
      ...personEpisode(600 + number, number),
      actor: "claude-code",
      ...over,
    });
    const episodes = [
      row(5, { actor: "git", title: "Commits" }),
      row(6, { title: "**Raise** the `limit`", instruction: 12 }),
    ];
    const panel = renderPanel({ ...base, why: { ...base.why, episodes } }, "ko");
    const why = section(panel, /^이유/);
    expect(within(why).getByText("커밋")).toBeTruthy();
    expect(why.textContent).toContain("“Raise the limit”");
    expect(why.textContent).not.toMatch(/Commits|\*\*|`/);
  });
});
