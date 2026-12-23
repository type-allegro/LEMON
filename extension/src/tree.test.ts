import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { DAY } from "./format";
import { NOW, decision, episode } from "../test/fixtures";
import { sessionFixture } from "../webview/session/fixture";
import { L10n } from "./l10n";
import english from "../l10n/src/tree.en.json";
import korean from "../l10n/src/tree.ko.json";
import commonEnglish from "../l10n/src/common.en.json";
import commonKorean from "../l10n/src/common.ko.json";
import editorEnglish from "../l10n/src/editor.en.json";
import editorKorean from "../l10n/src/editor.ko.json";
import viewsEnglish from "../l10n/src/views.en.json";
import viewsKorean from "../l10n/src/views.ko.json";
import sessionEnglish from "../webview/l10n/session.en.json";
import sessionKorean from "../webview/l10n/session.ko.json";
import type { LemonService } from "./service";
import type { Decision, Episode, Session } from "./shared/journal";
import type { WorkspaceState } from "./state";
import type { SessionRow } from "./shared/messages";
import {
  AGENT_HEX,
  DecisionsProvider,
  GroupItem,
  RunItem,
  SessionsProvider,
  groupItems,
  decisionItem,
  localizedTitle,
  sessionItem,
} from "./tree";
import { buildRows } from "./window/journal";
import { agentOf as windowAgentOf, readState } from "../webview/session/presentation";
import { windowFixture } from "../webview/session/fixture";

function fakeService(episodes: Episode[], decisions: Decision[], folders = 1) {
  const state = {
    id: "w1",
    folder: { name: "shop-api" },
    episodes: new Map(episodes.map((e) => [e.id, e])),
    decisions: new Map(decisions.map((d) => [d.id, d])),
    episodeList: () => episodes,
    decisionList: () => decisions,
  } as unknown as WorkspaceState;
  const states = new Map<string, WorkspaceState>([["a", state]]);
  if (folders > 1) states.set("b", state);
  return {
    onDidChange: new vscode.EventEmitter<void>().event,
    states,
    stateList: () => [...states.values()].slice(0, 1),
    allEpisodes: () => episodes,
    allDecisions: () => decisions,
    findDecision: (id: number) => {
      const d = decisions.find((x) => x.id === id);
      return d ? { state, decision: d } : undefined;
    },
    findEpisode: (id: number) => {
      const e = episodes.find((x) => x.id === id);
      return e ? { state, episode: e } : undefined;
    },
  } as unknown as LemonService;
}

/** The extension's localizer over the real sources of the areas the trees use. */
function localizerFor(setting: () => string = () => "en"): L10n {
  return new L10n({
    displayLanguage: () => "en",
    setting,
    bundle: (language) =>
      language === "ko"
        ? { ...korean, ...viewsKorean, ...editorKorean, ...commonKorean }
        : { ...english, ...viewsEnglish, ...editorEnglish, ...commonEnglish },
    catalog: () => ({}),
    loaded: () => undefined,
  });
}

const colorOf = (item: vscode.TreeItem) => (item.iconPath as vscode.ThemeIcon).color?.id;

it("DF2 keeps recent finishes visible for ten minutes in the native Sessions view", () => {
  const near = {
    ...sessionFixture,
    process: null,
    state: "ended" as const,
    ended: NOW - 3 * 60_000,
  };
  const old = { ...near, id: 2, number: 9, ended: NOW - 12 * 60_000 };
  const workspace = {
    id: near.workspace,
    sessions: new Map([
      [near.id, near],
      [old.id, old],
    ]),
  } as WorkspaceState;
  const rows = buildRows([workspace], new Map(), NOW);
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => "en",
    bundle: () => english,
    catalog: () => ({}),
    loaded: () => undefined,
  });
  expect(rows.map((row) => row.group)).toEqual(["running", "recent"]);
  expect(sessionItem(rows[0]!, l10n, NOW).label).toBe(`#${near.number} · 3m · Ended`);
  // An older finish has its time too, as every row has (P1-15).
  expect(sessionItem(rows[1]!, l10n, NOW).label).toBe("#9 · 12m · Ended");
});

describe("Decisions view", () => {
  const set = [
    decision({ id: 1, status: "assumption", key: "retry limit", value: "3", episode: 1 }),
    decision({
      id: 2,
      status: "decided",
      actor: "person",
      key: "rounding",
      value: "half-even",
      episode: null,
      created: NOW - 2 * DAY,
    }),
    decision({ id: 3, status: "confirmed", key: "order IDs", value: "ULID", supersedes: 4 }),
    decision({ id: 4, status: "replaced", key: "order IDs", value: "UUID v4", replacedBy: 3 }),
    decision({ id: 5, status: "retired", key: "old", value: "x" }),
  ];

  it("groups Needs you, Current and `<n> more` (collapsed)", () => {
    const provider = new DecisionsProvider(
      fakeService([episode()], set),
      localizerFor(),
      () => NOW,
    );
    const groups = provider.getChildren() as GroupItem[];
    expect(groups.map((g) => g.label)).toEqual(["Needs you", "Current", "2 more"]);
    expect(groups.map((g) => g.description)).toEqual(["1", "2", undefined]);
    expect(groups.map((g) => g.collapsibleState)).toEqual([
      vscode.TreeItemCollapsibleState.Expanded,
      vscode.TreeItemCollapsibleState.Expanded,
      vscode.TreeItemCollapsibleState.Collapsed,
    ]);
    const kids = (g: GroupItem) => provider.getChildren(g).map((i) => i.label);
    expect(kids(groups[0]!)).toEqual(["retry limit: 3"]);
    expect(kids(groups[1]!).sort()).toEqual(["order IDs: ULID", "rounding: half-even"]);
    expect(kids(groups[2]!).sort()).toEqual(["old: x", "order IDs: UUID v4"]);
    expect(provider.assumptions()).toBe(1);
    provider.dispose();
  });

  it("leads a decision to the event that made it, else to its episode (section 6.4)", () => {
    const l = localizerFor();
    const command = (over: Partial<Decision>) => decisionItem(l, decision(over), NOW).command;
    expect(command({ session: 4, episode: 9, event: 77 })).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "local", session: 4 }, target: { event: 77 } }],
    });
    expect(command({ session: 4, episode: 9, event: null })).toMatchObject({
      command: "lemon.openEpisode",
      arguments: [9],
    });
    expect(command({ session: null, episode: null, event: null })).toBeUndefined();
  });

  it("sets contextValue by status and shows who, episode and age", () => {
    const ep = episode({ id: 1, number: 42 });
    const l = localizerFor();
    const a = decisionItem(l, set[0]!, NOW, ep);
    expect(a.contextValue).toBe("lemon.assumption");
    expect(a.label).toBe("retry limit: 3");
    // The group says `Needs you`: the row keeps who decided, and the tooltip the rest.
    expect(a.description).toBe("Claude Code");
    expect((a.tooltip as vscode.MarkdownString).value).toContain(
      "assumption · Claude Code · #42 · 2 min ago",
    );
    expect(colorOf(a)).toBe("lemon.assumption");
    expect((a.iconPath as vscode.ThemeIcon).id).toBe("warning");
    const person = decisionItem(l, set[1]!, NOW);
    expect(person.contextValue).toBe("lemon.current");
    expect(person.description).toBe("you");
    const confirmed = decisionItem(l, set[2]!, NOW, undefined, set[3]);
    expect(confirmed.contextValue).toBe("lemon.current");
    expect(confirmed.description).toBe("Claude Code");
    expect((confirmed.tooltip as vscode.MarkdownString).value).toContain('replaced "UUID v4"');
    expect(decisionItem(l, set[3]!, NOW).contextValue).toBe("lemon.history");
    expect(decisionItem(l, set[4]!, NOW).contextValue).toBe("lemon.history");
    expect(a.decisionId).toBe(1);
  });

  it("omits empty groups", () => {
    const provider = new DecisionsProvider(fakeService([], [set[1]!]), localizerFor(), () => NOW);
    expect((provider.getChildren() as GroupItem[]).map((g) => g.label)).toEqual(["Current"]);
    provider.dispose();
  });
});

it("titles the Sessions and Decisions views in LEMON's language and follows a language change", () => {
  let setting = "en";
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle: (language) =>
      language === "ko" ? { ...korean, ...viewsKorean } : { ...english, ...viewsEnglish },
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const sessions: { title?: string } = {};
  const decisions: { title?: string } = {};
  const disposables = [
    localizedTitle(sessions, l10n, "view.sessions"),
    localizedTitle(decisions, l10n, "view.decisions"),
  ];
  expect([sessions.title, decisions.title]).toEqual(["Sessions", "Decisions"]);
  setting = "ko";
  l10n.refresh();
  expect([sessions.title, decisions.title]).toEqual(["세션", "결정"]);
  for (const disposable of disposables) disposable.dispose();
  setting = "en";
  l10n.refresh();
  expect(sessions.title).toBe("세션");
});

describe("Decisions tree words follow lemon.language (section 6.13)", () => {
  const set = [
    decision({
      id: 1,
      status: "assumption",
      key: "retry limit",
      value: "3",
      episode: 1,
      created: NOW,
    }),
    decision({
      id: 2,
      status: "decided",
      actor: "person",
      key: "rounding",
      value: "half-even",
      episode: 2,
      created: NOW,
    }),
    decision({
      id: 3,
      status: "confirmed",
      key: "order IDs",
      value: "ULID",
      supersedes: 4,
      created: NOW - 2 * DAY,
    }),
    decision({
      id: 4,
      status: "replaced",
      key: "order IDs",
      value: "UUID v4",
      replacedBy: 3,
      created: NOW,
    }),
  ];
  const episodes = [episode({ id: 2, number: 2 })];

  function words(provider: DecisionsProvider) {
    const groups = provider.getChildren() as GroupItem[];
    const rows = groups.flatMap((g) => provider.getChildren(g));
    return {
      groups: groups.map((g) => `${g.label} ${g.description ?? ""}`.trim()),
      rows: rows.map((r) => r.description),
      tips: rows.map((r) => (r.tooltip as vscode.MarkdownString).value),
      commands: rows.map((r) => r.command?.title),
    };
  }

  it("reads in English with LEMON's own words", () => {
    const provider = new DecisionsProvider(fakeService(episodes, set), localizerFor(), () => NOW);
    const en = words(provider);
    expect(en.groups).toEqual(["Needs you 1", "Current 2", "1 more"]);
    expect(en.rows).toEqual(["Claude Code", "you", "Claude Code", "replaced · Claude Code"]);
    expect(en.tips[1]).toContain("decided · you · #2 · just now");
    expect(en.tips[2]).toContain('confirmed · Claude Code · 2 days ago · replaced "UUID v4"');
    provider.dispose();
  });

  it("reads in Korean with VS Code in English, with the particle form of a value", () => {
    const provider = new DecisionsProvider(
      fakeService(episodes, set),
      localizerFor(() => "ko"),
      () => NOW,
    );
    const ko = words(provider);
    expect(ko.groups).toEqual(["확인 필요 1", "현재 2", "1개 더 보기"]);
    expect(ko.rows).toEqual(["Claude Code", "직접", "Claude Code", "대체됨 · Claude Code"]);
    expect(ko.tips[1]).toContain("결정됨 · 직접 · #2 · 방금");
    // `v4` ends in a digit read as 사, a vowel: 를.
    expect(ko.tips[2]).toContain("확정됨 · Claude Code · 2일 전 · UUID v4를 대체함");
    expect(ko.commands).toContain("에피소드 열기");
    expect(JSON.stringify(ko)).not.toMatch(
      /Needs you|Current|decided|confirmed|assumption|ago|you\b/,
    );
    provider.dispose();
  });

  it("changes on a language change without a reload", async () => {
    let setting = "en";
    const l10n = localizerFor(() => setting);
    const provider = new DecisionsProvider(fakeService(episodes, set), l10n, () => NOW);
    let fired = 0;
    provider.onDidChangeTreeData(() => (fired += 1));
    expect(words(provider).groups[1]).toBe("Current 2");
    setting = "ko";
    l10n.refresh();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fired).toBe(1);
    expect(words(provider).groups[1]).toBe("현재 2");
    setting = "en";
    l10n.refresh();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(words(provider).groups[1]).toBe("Current 2");
    provider.dispose();
    setting = "ko";
    l10n.refresh();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fired).toBe(2);
  });
});

describe("the root a tree served last", () => {
  const decisions = [decision({ id: 1, status: "decided", actor: "person", key: "k", value: "v" })];

  it("is the seq and the language of the last getChildren of the Decisions root", async () => {
    let setting = "en";
    const l10n = localizerFor(() => setting);
    const provider = new DecisionsProvider(fakeService([episode()], decisions), l10n, () => NOW);
    expect(provider.served).toBeUndefined();
    const [group] = provider.getChildren() as GroupItem[];
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    // A group's children are no root: the marker stays.
    provider.getChildren(group);
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    // The switch alone serves nothing: until VS Code asks for the root again, the rows on screen
    // are the English ones, and the marker says so.
    setting = "ko";
    l10n.refresh();
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    expect(provider.getChildren()[0]?.label).toBe("현재");
    expect(provider.served).toEqual({ seq: 2, language: "ko" });
    provider.dispose();
  });

  it("is the same for the Sessions root, which also serves when it has no row", () => {
    let setting = "en";
    const l10n = localizerFor(() => setting);
    const near = {
      ...sessionFixture,
      process: null,
      state: "ended" as const,
      ended: NOW - 3 * 60_000,
    };
    const workspace = {
      id: near.workspace,
      sessions: new Map([[near.id, near]]),
    } as WorkspaceState;
    const window = {
      state: { sessions: [] as ReturnType<typeof buildRows> },
      onDidChange: () => ({ dispose() {} }),
    };
    const provider = new SessionsProvider(
      { ...fakeService([], []), stateList: () => [] } as unknown as LemonService,
      window as never,
      l10n,
    );
    expect(provider.served).toBeUndefined();
    expect(provider.getChildren()).toEqual([]);
    expect(provider.served).toEqual({ seq: 1, language: "en" });
    window.state.sessions = buildRows([workspace], new Map(), NOW);
    setting = "ko";
    l10n.refresh();
    const [row] = provider.getChildren();
    expect(row?.label).toMatch(/^#\d+ · (방금|\d+(분|시간|일)) · 종료됨$/);
    expect(provider.served).toEqual({ seq: 2, language: "ko" });
    provider.getChildren(row);
    expect(provider.served).toEqual({ seq: 2, language: "ko" });
    provider.dispose();
  });
});

describe("a session of no agent in the Sessions view (N5-P1-2, K4-3)", () => {
  it("lists unlinked MCP calls while a request waits, in the display language, and never a person's edits", () => {
    let setting = "en";
    const l10n = localizerFor(() => setting);
    const unlinked: Session = {
      ...sessionFixture,
      id: 31,
      number: 22,
      actor: "other" as const,
      tool: "mcp",
      title: "Unlinked MCP calls",
      state: "running" as const,
      process: null,
      now: { ...sessionFixture.now!, activity: "approval" as const },
    };
    const person: Session = {
      ...sessionFixture,
      id: 32,
      actor: "person" as const,
      tool: "person",
      title: "Your edits",
      state: "running" as const,
      process: null,
      now: null,
    };
    const workspace = {
      id: unlinked.workspace,
      sessions: new Map<number, Session>([
        [unlinked.id, unlinked],
        [person.id, person],
      ]),
    } as unknown as WorkspaceState & { sessions: Map<number, Session> };
    const window = {
      state: { sessions: [] as ReturnType<typeof buildRows> },
      onDidChange: () => ({ dispose() {} }),
    };
    const provider = new SessionsProvider(
      { ...fakeService([], []), stateList: () => [workspace] } as unknown as LemonService,
      window as never,
      l10n,
    );
    // A row, so the view does not say that there is no agent session beside a waiting request.
    const rows = provider.getChildren();
    expect(rows.map((item) => item.description)).toEqual(["Unlinked MCP calls"]);
    expect(rows[0]?.label).toMatch(/^#22 · .+ · Waiting for approval$/);
    setting = "ko";
    l10n.refresh();
    expect(provider.getChildren().map((item) => item.description)).toEqual([
      "연결되지 않은 MCP 호출",
    ]);
    // Answered: the session no longer waits and leaves the view, as a person's session never enters.
    workspace.sessions.set(unlinked.id, { ...unlinked, seq: unlinked.seq + 1, now: null });
    expect(provider.getChildren()).toEqual([]);
    provider.dispose();
  });
});

/** The dark SVG of a row's icon. */
const svgOf = (item: vscode.TreeItem) =>
  decodeURIComponent((item.iconPath as { dark: vscode.Uri }).dark.toString());
const letterOf = (item: vscode.TreeItem) => />(.)<\/text>/.exec(svgOf(item))?.[1];
/** Whether the icon has a badge: a disc at its corner. */
const badged = (item: vscode.TreeItem) => /<circle/.test(svgOf(item));

describe("the agent of a session of no agent (N6-P2-3)", () => {
  const state = windowFixture();
  const approval = state.selected!.approvals[0]!;
  const unlinked: Session = {
    ...sessionFixture,
    id: 31,
    number: 22,
    actor: "other",
    tool: "mcp",
    title: "Unlinked MCP calls",
    state: "running",
    process: null,
    now: { ...sessionFixture.now!, activity: "approval" },
  };
  const row: SessionRow = { host: "local", session: unlinked, pending: 1, group: "running" };
  const selectedWith = (approvals: (typeof approval)[], host = "local") => ({
    ...state.selected!,
    host,
    session: unlinked,
    approvals,
    questions: [],
  });

  it("is the agent of its waiting request, as in the window", () => {
    const l10n = localizerFor();
    for (const [tool, letter, name] of [
      ["claude-code", "C", "Claude Code"],
      ["codex", "X", "Codex"],
    ] as const) {
      const selected = selectedWith([{ ...approval, session: 31, tool, state: "pending" }]);
      const item = sessionItem(row, l10n, NOW, selected);
      expect(windowAgentOf(unlinked, selected)).toBe(tool);
      expect(letterOf(item)).toBe(letter);
      expect(item.tooltip).toMatch(new RegExp(`^Unlinked MCP calls\\n${name} · #22 · `));
    }
  });

  it("names the newest request once none waits, and the window's `?` when it has none to go by", () => {
    const l10n = localizerFor();
    const done = (tool: "claude-code" | "codex", requested: number) => ({
      ...approval,
      id: `a-000000000000000${requested}`,
      session: 31,
      tool,
      state: "approved" as const,
      requested,
    });
    const both = selectedWith([done("codex", 2), done("claude-code", 1)]);
    expect(windowAgentOf(unlinked, both)).toBe("codex");
    expect(letterOf(sessionItem(row, l10n, NOW, both))).toBe("X");
    // Another session, or the same number on desktop, says nothing about this one.
    const pending = { ...approval, session: 31, state: "pending" as const };
    for (const selected of [
      undefined,
      null,
      selectedWith([]),
      selectedWith([pending], "desktop"),
      { ...selectedWith([pending]), session: sessionFixture },
    ])
      expect(letterOf(sessionItem(row, l10n, NOW, selected))).toBe("?");
  });

  it("reaches the rows of the view from the window's state", () => {
    const window = {
      state: {
        sessions: [row],
        selected: selectedWith([{ ...approval, session: 31, state: "pending" }]),
      },
      onDidChange: () => ({ dispose() {} }),
    };
    const provider = new SessionsProvider(fakeService([], []), window as never, localizerFor());
    expect(provider.getChildren().map(letterOf)).toEqual(["C"]);
    provider.dispose();
  });
});

describe("a row's state in the window's words (N6-P2-6)", () => {
  const passed = { state: "passed" as const, checks: [] };
  const base: Session = {
    ...sessionFixture,
    state: "running",
    process: null,
    now: null,
    verification: passed,
  };
  const now = (activity: NonNullable<Session["now"]>["activity"], code = "now.idle") => ({
    ...sessionFixture.now!,
    activity,
    text: { code, args: {}, text: "" },
  });
  const process = (state: NonNullable<Session["process"]>["state"]) => ({
    ...sessionFixture.process!,
    state,
  });
  const idle: Session = { ...base, state: "idle", now: now("idle") };
  const cases: [string, Session, number, string, boolean][] = [
    // what it is, the session, its waiting requests, the row's word, whether it has a badge
    ["idle", idle, 0, "Idle", false],
    ["done", { ...idle, now: now("idle", "now.done") }, 0, "Done", false],
    ["running", base, 0, "Running", true],
    ["an approval", { ...base, now: now("approval") }, 1, "Waiting for approval", true],
    ["a question", { ...base, now: now("question") }, 1, "Waiting for your answer", true],
    [
      "a waiting process",
      { ...base, process: process("waiting") },
      0,
      "Waiting for approval",
      true,
    ],
    ["paused", { ...base, state: "paused" }, 0, "Paused", true],
    ["a paused process", { ...base, process: process("paused") }, 0, "Paused", true],
    [
      "failed checks",
      { ...idle, verification: { state: "failed", checks: [] } },
      0,
      "Check failed",
      true,
    ],
    [
      "a failed process",
      { ...base, state: "ended", ended: NOW, process: process("failed") },
      0,
      "Failed",
      true,
    ],
    ["ended", { ...base, state: "ended", ended: NOW }, 0, "Ended", false],
  ];
  /** The window's words, as its chip and its filter write them. */
  const windowWord = (session: Session, pending: number, catalog: Record<string, string>) =>
    catalog[`session.state.${readState({ host: "local", session, pending, group: "running" })}`]!;

  it("says for every state what the window says, in both languages", () => {
    for (const [language, catalog] of [
      ["en", sessionEnglish],
      ["ko", sessionKorean],
    ] as const) {
      const l10n = localizerFor(() => language);
      for (const [name, session, pending] of cases) {
        const row: SessionRow = { host: "local", session, pending, group: "running" };
        const word = String(sessionItem(row, l10n, NOW).label)
          .split(" · ")
          .slice(2)
          .join(" · ");
        // Letter for letter: `Running` here and `running` there are two words (G8-DESIGN-8 P2-33).
        expect(word, `${name} in ${language}`).toBe(windowWord(session, pending, catalog));
      }
    }
  });

  it("has the badge of the state, and none while the session is idle, done or ended", () => {
    const l10n = localizerFor();
    for (const [name, session, pending, word, badge] of cases) {
      const item = sessionItem({ host: "local", session, pending, group: "running" }, l10n, NOW);
      expect(String(item.label).endsWith(` · ${word}`), `${name}: ${String(item.label)}`).toBe(
        true,
      );
      expect(badged(item), name).toBe(badge);
      // The green disc means running, and nothing else has it.
      expect(svgOf(item).includes("#3FB950"), name).toBe(word === "Running");
    }
  });

  it("counts the requests of the selected session one by one, as the window does", () => {
    const state = windowFixture();
    const approval = { ...state.selected!.approvals[0]!, state: "approved" as const };
    const question = {
      id: "q-1",
      session: base.id,
      episode: null,
      question: "Which limit?",
      options: [],
      default: null,
      why: null,
      key: null,
      state: "pending" as const,
      answer: null,
      option: null,
      decision: null,
      seq: 1,
    };
    const selected = {
      ...state.selected!,
      host: "local",
      session: base,
      approvals: [approval],
      questions: [question],
    };
    const row: SessionRow = { host: "local", session: base, pending: 1, group: "running" };
    expect(readState(row, selected)).toBe("question");
    expect(sessionItem(row, localizerFor(), NOW, selected).label).toMatch(
      / · Waiting for your answer$/,
    );
  });

  it("says a question of a Run's agent as a question", () => {
    const row: SessionRow = {
      host: "local",
      session: { ...base, run: "7", now: now("question") },
      pending: 1,
      group: "running",
    };
    const [run] = groupItems([row], localizerFor(), NOW);
    expect(run?.label).toMatch(/^Run #7 · .+ · Waiting for your answer$/);
  });
});

describe("Sessions view rows (P1-15, P2-10)", () => {
  const manifest = JSON.parse(
    readFileSync(join(process.cwd(), "extension", "package.json"), "utf8"),
  ) as { contributes: { colors: { id: string; defaults: Record<string, string> }[] } };
  const l10n = localizerFor();
  const row = (
    id: number,
    over: Partial<SessionRow["session"]> = {},
    rest: Partial<SessionRow> = {},
  ) =>
    ({
      host: "local",
      session: {
        ...sessionFixture,
        process: null,
        id,
        title: "Add a monthly budget cap warning to the report",
        state: "running" as const,
        started: NOW - 2 * 60_000,
        ended: null,
        run: null,
        verification: { state: "none" as const, checks: [] },
        ...over,
      },
      pending: 0,
      group: "running" as const,
      ...rest,
    }) satisfies SessionRow;

  it("says the host's session of unlinked MCP calls in the person's language (K4-3)", () => {
    let setting = "en";
    const l10n = localizerFor(() => setting);
    const unlinked = row(21, { actor: "other", title: "Unlinked MCP calls" });
    expect(sessionItem(unlinked, l10n, NOW).description).toBe("Unlinked MCP calls");
    setting = "ko";
    l10n.refresh();
    const item = sessionItem(unlinked, l10n, NOW);
    expect(item.description).toBe("연결되지 않은 MCP 호출");
    expect(String(item.tooltip)).toContain("연결되지 않은 MCP 호출");
    // A title the person or the agent wrote is never translated.
    expect(sessionItem(row(22, { title: "Unlinked" }), l10n, NOW).description).toBe("Unlinked");
  });

  it("names a waiting, a questioning and an idle session in one wording (N4-P2-14, K4-7)", () => {
    const word = (bundle: Record<string, string>, key: string) => bundle[`tree.${key}`];
    expect(["waiting", "question", "idle"].map((key) => word(english, key))).toEqual([
      "Waiting for approval",
      "Waiting for your answer",
      "Idle",
    ]);
    expect(["waiting", "question", "idle"].map((key) => word(korean, key))).toEqual([
      "승인 대기 중",
      "답변 대기 중",
      "쉬는 중",
    ]);
    // An idle session does not read as a waiting one: no two states share a Korean word.
    const states = ["waiting", "question", "idle", "paused", "failed", "running", "ended"];
    expect(new Set(states.map((key) => word(korean, key))).size).toBe(states.length);
  });

  it("starts with the number of the session's newest episode, and with the age before the first one", () => {
    const label = (over: Partial<SessionRow["session"]>) =>
      sessionItem(row(31, over, { pending: 1 }), l10n, NOW).label;
    // Three episodes, the newest of them #14: the number a notification and a lens say.
    expect(label({ episodes: [40, 41, 47], number: 14 })).toBe("#14 · 2m · Waiting for approval");
    expect(label({ episodes: [], number: null })).toBe("2m · Waiting for approval");
    // An older host sends no number: the ID of the session is no substitute.
    const { number: _, ...older } = row(31, {}, { pending: 1 }).session;
    const item = sessionItem({ ...row(31, {}, { pending: 1 }), session: older }, l10n, NOW);
    expect(item.label).toBe("2m · Waiting for approval");
    // What the row opens is still found by the ID.
    expect(item.id).toBe(sessionItem(row(31), l10n, NOW).id);
  });

  it("tells sessions with one title apart: agent letter, state word, `#<n>` and age", () => {
    const rows = [
      row(11, { actor: "claude-code", number: 21 }, { pending: 1 }),
      row(12, { actor: "codex", started: NOW - 3 * 3_600_000, number: 22 }),
      row(13, { actor: "cursor", state: "paused", started: NOW - 30_000, number: 23 }),
      row(14, {
        actor: "claude-code",
        verification: { state: "failed", checks: [] },
        number: 24,
      }),
    ];
    const items = rows.map((r) => sessionItem(r, l10n, NOW));
    expect(items.map((i) => i.label)).toEqual([
      "#21 · 2m · Waiting for approval",
      "#22 · 3h · Running",
      "#23 · now · Paused",
      "#24 · 2m · Check failed",
    ]);
    // The same title on all four; the visible prefix distinguishes them.
    expect(new Set(items.map((i) => i.label)).size).toBe(4);
    expect(new Set(items.map((i) => i.description)).size).toBe(1);
    const svg = (item: vscode.TreeItem) =>
      decodeURIComponent(
        (item.iconPath as { dark: vscode.Uri }).dark.toString().split(",").slice(1).join(","),
      );
    expect(items.map((i) => />(\w)<\/text>/.exec(svg(i))?.[1])).toEqual(["C", "X", "U", "C"]);
    // Each state has a badge of its own, so the icon says it too (the word is in the description).
    expect(new Set(items.map(svg)).size).toBe(4);
  });

  it("reads the agent colors from the manifest, so the letters match the Project Map", () => {
    const color = (id: string) => manifest.contributes.colors.find((c) => c.id === id)!.defaults;
    expect(AGENT_HEX["claude-code"]).toEqual([
      color("lemon.claudeCode").dark,
      color("lemon.claudeCode").light,
    ]);
    expect(AGENT_HEX.codex).toEqual([color("lemon.codex").dark, color("lemon.codex").light]);
    expect(AGENT_HEX.cursor).toEqual([color("lemon.cursor").dark, color("lemon.cursor").light]);
  });

  it("says a title an agent or a person wrote in Markdown in plain words, on every row", () => {
    const marked = "**Fix** the [CSV import](docs/csv.md) of `dates.ts`";
    const plain = "Fix the CSV import of dates.ts";
    const item = sessionItem(row(1, { title: marked }), l10n, NOW);
    expect(item.description).toBe(plain);
    expect(String(item.tooltip)).toContain(plain);
    const info = new Map([["cr-7", { number: 7, title: marked }]]);
    const [run] = groupItems([row(4, { title: marked, run: "cr-7" })], l10n, NOW, info);
    expect([run!.description, String(run!.tooltip).split("\n")[0]]).toEqual([
      plain,
      `Run #7 · ${plain}`,
    ]);
    // A title of marks alone stays as it is rather than leave the row without a name.
    expect(sessionItem(row(3, { title: "```" }), l10n, NOW).description).toBe("```");
  });

  it("gives a Run one row, `Run #<n> · <title>`, with its sessions under it", () => {
    const rows = [
      row(1, { title: "Add monthly budget limits", number: 5 }),
      row(2, { title: "Codex part", actor: "codex", run: "cr-7" }),
      row(3, { title: "Shorter README examples", actor: "cursor", number: 6 }),
      row(4, { title: "Claude part", run: "cr-7", verification: { state: "failed", checks: [] } }),
    ];
    const info = new Map([["cr-7", { number: 7, title: "Fix CSV import dates" }]]);
    const top = groupItems(rows, l10n, NOW, info);
    expect(top.map((i) => i.label)).toEqual([
      "#5 · 2m · Running",
      "Run #7 · 2m · Check failed",
      "#6 · 2m · Running",
    ]);
    const run = top[1] as RunItem;
    // The Run row has its state words and its age, as every session row has (P1-15).
    expect(run.description).toBe("Fix CSV import dates");
    expect(run.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
    expect(run.command).toMatchObject({ command: "lemon.openRun", arguments: ["cr-7"] });
    expect(run.members.map((i) => i.description)).toEqual(["Codex part", "Claude part"]);
    // Until the host tells the number, the row still groups and does not invent one.
    expect(groupItems(rows, l10n, NOW)[1]?.description).toBe("Codex part");
    expect(groupItems(rows, l10n, NOW)[1]?.label).toBe("Run · 2m · Check failed");
    // The window's own state knows it too, before the host was asked for the names (P2-33).
    const [, known] = groupItems(rows, l10n, NOW, new Map(), undefined, { "cr-7": 7 });
    expect(known?.label).toBe("Run #7 · 2m · Check failed");
  });

  it("keeps the state of a desktop session beside `desktop`", () => {
    const desktop = row(5, { actor: "codex", number: 8 }, { host: "desktop" });
    expect(sessionItem(desktop, l10n, NOW).label).toBe("#8 · 2m · Running · desktop");
  });

  it("names a waiting question, and keeps the title and full state available", () => {
    const item = sessionItem(
      row(7, { now: { ...sessionFixture.now!, activity: "question" }, number: 9 }, { pending: 1 }),
      l10n,
      NOW,
    );
    expect(item.label).toBe("#9 · 2m · Waiting for your answer");
    expect(item.description).toBe("Add a monthly budget cap warning to the report");
    expect(item.tooltip).toContain("Waiting for your answer");
  });

  it("serves the groups through the provider, asking the host for the Run numbers once", async () => {
    const calls: unknown[] = [];
    const service = {
      ...fakeService([], []),
      client: {
        call: async (method: string, params: unknown) => {
          calls.push([method, params]);
          return { runs: [{ id: "cr-7", number: 7, title: "Fix CSV import dates" }] };
        },
      },
    } as unknown as LemonService;
    const window = {
      state: { sessions: [row(2, { run: "cr-7", workspace: "w1" }), row(4, { run: "cr-7" })] },
      onDidChange: () => ({ dispose() {} }),
    };
    const provider = new SessionsProvider(service, window as never, l10n);
    let fired = 0;
    provider.onDidChangeTreeData(() => (fired += 1));
    expect(provider.getChildren().map((i) => i.label)).toEqual([
      expect.stringMatching(/^Run · .* · 2 agents$/),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fired).toBe(1);
    const [run] = provider.getChildren();
    expect(run?.description).toBe("Fix CSV import dates");
    expect(provider.getChildren(run)).toHaveLength(2);
    expect(calls).toHaveLength(1);
    provider.dispose();
  });
});
