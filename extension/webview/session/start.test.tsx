// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

it("W16 exposes all first-run steps and installed and missing tools", () => {
  mountSession(windowFixture("first"));
  for (const name of [
    "Watch, approve and undo what agents do in expense-cli",
    "Connect your agents",
    "Look at the map",
    "Start a task",
  ]) {
    expect(screen.getByRole("heading", { name })).toBeTruthy();
  }
  expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(2);
  expect(screen.getByRole("button", { name: "How to install" })).toBeTruthy();
});

it("W16 first run matches start-first-run-*.png: one primary Connect, the map sentence, one agent picker", () => {
  const { container } = mountSession(windowFixture("first"));
  const [first, second] = screen.getAllByRole("button", { name: "Connect" });
  expect(first?.classList.contains("session-primary")).toBe(true);
  expect(second?.classList.contains("session-primary")).toBe(false);
  const map = screen.getByRole("heading", { name: "Look at the map" }).parentElement!;
  expect(map.textContent).toContain(
    "LEMON read 31 files and found 5 modules. The flow starts at bin/cli.ts. While an agent works, the map lights up the file it edits and the files it reads.",
  );
  expect(map.querySelector("code")?.textContent).toBe("bin/cli.ts");
  // One tool and model picker (section 6.5), no separate tool or model select.
  expect(screen.getByRole("combobox", { name: "Agent and model" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Tool" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Model" })).toBeNull();
  // The empty list carries Import under its sentence and no filter (start-*.png).
  const list = within(screen.getByRole("complementary", { name: "Sessions" }));
  expect(list.queryByRole("searchbox")).toBeNull();
  expect(list.queryByRole("button", { name: "Session filters" })).toBeNull();
  const empty = container.querySelector(".session-list-empty") as HTMLElement;
  expect(within(empty).getByRole("button", { name: "Import a past session…" })).toBeTruthy();
  expect(container.querySelector(".session-list-footer")).toBeNull();
});

it("W16 the map sentence and the context rail write 1 file and 1 module in the singular, in English and Korean", () => {
  const one = windowFixture("first");
  one.start!.mapSummary = { ...one.start!.mapSummary!, modules: 1, files: 1 };
  const page = mountSession(one);
  const map = () => page.container.querySelector("p.session-meta code")!.parentElement!;
  expect(map().textContent).toContain(
    "LEMON read 1 file and found 1 module. The flow starts at bin/cli.ts.",
  );
  page.language("ko");
  expect(map().textContent).toContain("LEMON이 파일 1개를 읽어 모듈 1개를 찾았습니다.");
  page.unmount();

  const rail = windowFixture("live");
  rail.start!.mapSummary = { ...rail.start!.mapSummary!, modules: 1, files: 1 };
  const live = mountSession(rail);
  const entry = () => live.container.querySelector(".session-context")?.textContent ?? "";
  expect(entry()).toMatch(/Entry bin\/cli\.ts · 1 module · 1 file · updated /);
  live.language("ko");
  expect(entry()).toMatch(/진입점 bin\/cli\.ts · 모듈 1개 · 파일 1개 · /);
  live.unmount();

  const many = mountSession(windowFixture("live"));
  expect(many.container.querySelector(".session-context")?.textContent).toMatch(
    /Entry bin\/cli\.ts · 5 modules · 31 files · updated /,
  );
});

it("W16 shows the no-session guidance and changes language on the mounted page", () => {
  const state = windowFixture("empty");
  const page = mountSession(state);
  expect(screen.getByRole("heading", { name: "No agent is working in expense-cli" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "What you will see once it starts" })).toBeTruthy();
  page.language("ko");
  expect(
    screen.getByRole("heading", { name: "expense-cli에서 작업 중인 에이전트가 없습니다" }),
  ).toBeTruthy();
});

it("W16 no session matches start-no-session-*.png: command chips, tool chips, rules and keys on tiles", () => {
  const { container } = mountSession(windowFixture("empty"), {
    keys: { approve: "Alt+A", deny: "Alt+D" },
  });
  const intro = container.querySelector(".session-start > p") as HTMLElement;
  expect(Array.from(intro.querySelectorAll("code")).map((code) => code.textContent)).toEqual([
    "claude",
    "codex",
    "cursor-agent",
  ]);
  expect(intro.textContent).toBe(
    "Start a task below, or run claude, codex or cursor-agent in a terminal in this folder. The session appears here as soon as it starts.",
  );
  // The words of each chip, after the tool's mark.
  const chips = Array.from(container.querySelectorAll(".session-tool-chip")).map((chip) =>
    Array.from(chip.childNodes)
      .filter((node) => !(node instanceof Element && node.classList.contains("mark")))
      .map((node) => node.textContent)
      .join(""),
  );
  expect(chips).toEqual(["Claude Code", "Codex", "Cursor not found"]);
  const approvals = screen.getByText("Approvals").parentElement as HTMLElement;
  expect(Array.from(approvals.querySelectorAll("kbd")).map((key) => key.textContent)).toEqual([
    "Alt+A",
    "Alt+D",
  ]);
  expect(approvals.textContent).toContain(
    "in a notification and in the status bar. Alt+A approves, Alt+D denies.",
  );
  const rail = within(screen.getByRole("complementary", { name: "Context" }));
  expect(rail.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
});

/** The row under the composer of the no-session screen, as a person reads it: its words in order. */
function connectionRow(tools: NonNullable<SessionWindowState["start"]>["tools"]) {
  const state = windowFixture("empty");
  state.start!.tools = tools;
  const page = mountSession(state);
  const row = page.container.querySelector<HTMLElement>(".session-start-connected")!;
  const words = () => {
    const copy = row.cloneNode(true) as HTMLElement;
    for (const mark of copy.querySelectorAll(".mark, .codicon")) mark.remove();
    return [...copy.querySelectorAll(".session-start-group")].map((group) =>
      [...group.children].flatMap((tool) => [...tool.children].map((child) => child.textContent)),
    );
  };
  return { page, row, words };
}

const claude = { tool: "claude-code", version: "claude 2.1.349", signedIn: null } as const;
const codex = { tool: "codex", version: "codex 0.177.4", signedIn: null } as const;
const cursor = { tool: "cursor", version: null, signedIn: null } as const;

it("names only connected tools under Connected, and gives an installed one its own Connect (G8-FIRSTFIX-1)", () => {
  const { page, row, words } = connectionRow([
    { ...claude, connected: true },
    { ...codex, connected: false },
    { ...cursor, connected: false },
  ]);
  expect(words()).toEqual([
    ["Connected", "Claude Code"],
    ["Not connected", "Codex", "Connect"],
    ["Cursor not found"],
  ]);
  // Where the row wraps, a tool keeps the name of its group and its Connect beside it.
  expect([...row.querySelectorAll(".session-start-tool")].map((tool) => tool.textContent)).toEqual([
    expect.stringMatching(/^Connected.*Claude Code$/),
    expect.stringMatching(/^Not connected.*Codex.*Connect$/),
    expect.stringMatching(/Cursor not found$/),
  ]);
  // The first run's Connect of the same tool, named after it for a screen reader.
  fireEvent.click(within(row).getByRole("button", { name: "Connect Codex" }));
  expect(page.posted).toContainEqual({ type: "command", command: "lemon.connectCodex" });
  fireEvent.click(within(row).getByRole("button", { name: "Manage" }));
  expect(page.posted).toContainEqual({ type: "command", command: "lemon.connectAgent" });
  page.language("ko");
  expect(words()).toEqual([
    ["연결됨", "Claude Code"],
    ["연결 안 됨", "Codex", "연결"],
    ["Cursor를 찾을 수 없음"],
  ]);
});

const attention = {
  code: "codexTrust.status",
  args: {},
  text: "Needs attention: trust the hooks in Codex (/hooks)",
};

it("a connected Codex whose hooks wait for trust says so and never Connected, as the agent picker does", () => {
  const tools = [
    { ...claude, connected: true },
    { ...codex, connected: true, attention },
    { ...cursor, connected: false },
  ];
  const { words } = connectionRow(tools);
  expect(words()).toEqual([
    ["Connected", "Claude Code"],
    ["Codex", attention.text],
    ["Cursor not found"],
  ]);
  cleanup();
  // The list of the first run says it too.
  const state = windowFixture("first");
  state.start!.tools = tools;
  const list = mountSession(state).container.querySelector(".session-connect-list")!;
  const row = [...list.children].find((item) => item.textContent.includes("Codex"))!;
  expect(row.textContent).toContain(attention.text);
  expect(row.textContent).not.toContain("Connected");
});

it("with no tool connected the no-session screen does not say Connected (G8-FIRSTFIX-1)", () => {
  const { page, row, words } = connectionRow([
    { ...claude, connected: false },
    { ...codex, connected: false },
    { ...cursor, connected: false },
  ]);
  expect(words()).toEqual([
    ["Not connected", "Claude Code", "Connect", "Codex", "Connect"],
    ["Cursor not found"],
  ]);
  const start = page.container.querySelector(".session-start")!;
  const said = [
    start.textContent,
    ...[...start.querySelectorAll("[title], [aria-label]")].flatMap((el) => [
      el.getAttribute("title"),
      el.getAttribute("aria-label"),
    ]),
  ].join(" | ");
  expect(said).not.toMatch(/\bConnected\b/);
  fireEvent.click(within(row).getByRole("button", { name: "Connect Claude Code" }));
  expect(page.posted).toContainEqual({ type: "command", command: "lemon.connectClaudeCode" });
});

const three = [claude, codex, { ...cursor, version: "cursor-agent 2026.11.02" }];
it.each([
  [0, [["Not connected", "Claude Code", "Connect", "Codex", "Connect", "Cursor", "Connect"]]],
  [
    1,
    [
      ["Connected", "Claude Code"],
      ["Not connected", "Codex", "Connect", "Cursor", "Connect"],
    ],
  ],
  [
    2,
    [
      ["Connected", "Claude Code", "Codex"],
      ["Not connected", "Cursor", "Connect"],
    ],
  ],
  [3, [["Connected", "Claude Code", "Codex", "Cursor"]]],
])("groups three installed tools with %i of them connected (G8-FIRSTFIX-1)", (count, groups) => {
  const { page, words } = connectionRow(
    three.map((tool, i) => ({ ...tool, connected: i < count })),
  );
  expect(words()).toEqual(groups);
  page.language("ko");
  const korean: Record<string, string> = {
    Connected: "연결됨",
    "Not connected": "연결 안 됨",
    Connect: "연결",
  };
  expect(words()).toEqual(groups.map((group) => group.map((word) => korean[word] ?? word)));
});

it("a computer with no agent says each is not found, and nothing about connections (G8-FIRSTFIX-1)", () => {
  const { words } = connectionRow(
    [claude, codex, cursor].map((tool) => ({ ...tool, version: null, connected: false })),
  );
  expect(words()).toEqual([["Claude Code not found", "Codex not found", "Cursor not found"]]);
});

it("a tool connected without its command on this computer is connected (G8-FIRSTFIX-1)", () => {
  // Cursor's hooks work from the editor, with no cursor-agent installed.
  const { words } = connectionRow([
    { ...claude, connected: false },
    { ...codex, version: null, connected: false },
    { ...cursor, connected: true },
  ]);
  expect(words()).toEqual([
    ["Connected", "Cursor"],
    ["Not connected", "Claude Code", "Connect"],
    ["Codex not found"],
  ]);
});

it("the first run's rows say how each tool is signed in, and what to run when it is not (G8-FIRSTFIX-1)", () => {
  const state = windowFixture("first");
  state.start!.tools = [
    { ...claude, signedIn: false, connected: false },
    { ...codex, signedIn: false, connected: false },
    // Its login cannot be read: nothing is said about it.
    { tool: "cursor", version: "cursor-agent 2026.11.02", signedIn: null, connected: false },
  ];
  const page = mountSession(state);
  const rows = () => [
    ...page.container.querySelectorAll<HTMLElement>(".session-connect-list .session-meta"),
  ];
  const commands = () =>
    rows().map((row) => [...row.querySelectorAll("code")].map((code) => code.textContent));
  expect(rows().map((row) => row.textContent)).toEqual([
    "claude 2.1.349 · not signed in: run claude in a terminal and sign in",
    "codex 0.177.4 · not signed in: run codex login in a terminal",
    "cursor-agent 2026.11.02",
  ]);
  expect(commands()).toEqual([["claude"], ["codex login"], []]);
  page.language("ko");
  expect(rows().map((row) => row.textContent)).toEqual([
    "claude 2.1.349 · 로그인 필요: 터미널에서 claude를 실행해 로그인하세요",
    "codex 0.177.4 · 로그인 필요: 터미널에서 codex login을 실행하세요",
    "cursor-agent 2026.11.02",
  ]);
  expect(commands()).toEqual([["claude"], ["codex login"], []]);
  page.unmount();
  const fine = mountSession(windowFixture("first"));
  expect(fine.container.querySelector(".session-connect-list .session-meta")?.textContent).toBe(
    "claude 2.1.349 · signed in",
  );
});
