// Approvals in VS Code (docs/extension.md sections 6.7, 8.4 to 8.6 and 23.3): the view's rows, the
// status bar text, the notifications, the commands' messages and approval.configure.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  info: [] as { message: string; items: string[] }[],
  warnings: [] as { message: string; detail?: string; items: string[] }[],
  answer: undefined as string | undefined | Promise<string>,
  /** The session window is the active editor. */
  tabs: false,
  pick: undefined as ((items: { label: string }[]) => unknown) | undefined,
  input: undefined as string | undefined,
  inputs: [] as { title?: string; prompt?: string; validate?: (v: string) => unknown }[],
  focused: false,
  alwaysAsk: true as boolean | undefined,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  class TabInputWebview {
    constructor(readonly viewType: string) {}
  }
  return {
    ...actual,
    TabInputWebview,
    window: {
      ...actual.window,
      get state() {
        return { focused: ui.focused };
      },
      get tabGroups() {
        const tab = {
          isActive: true,
          input: new TabInputWebview("mainThreadWebview-lemon.session"),
        };
        return { all: ui.tabs ? [{ tabs: [tab] }] : [] };
      },
      showInformationMessage: async (message: string, ...items: string[]) => {
        ui.info.push({ message, items });
        return ui.answer;
      },
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const options =
          typeof rest[0] === "object" && rest[0] !== null
            ? (rest.shift() as { detail?: string })
            : {};
        ui.warnings.push({ message, detail: options.detail, items: rest as string[] });
        return ui.answer;
      },
      showQuickPick: async (items: { label: string }[]) => ui.pick?.(items),
      showInputBox: async (options: {
        title?: string;
        prompt?: string;
        validateInput?: (v: string) => unknown;
      }) => {
        ui.inputs.push({
          title: options.title,
          prompt: options.prompt,
          validate: options.validateInput,
        });
        return ui.input;
      },
    },
    workspace: {
      getConfiguration: () => ({
        get: (key: string, fallback: unknown) =>
          key === "lemon.risk.alwaysAsk" ? ui.alwaysAsk : fallback,
      }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
  };
});

import {
  APPROVAL_COMMANDS,
  Approvals,
  ApprovalsTree,
  ChangeIds,
  type Pending,
  PendingItem,
  ROW_ASK_MAX,
  RuleItem,
  RulesNode,
  itemDescription,
  itemLabel,
  itemSentence,
  matchLabel,
  methodOf,
  notification,
  oldestFirst,
  onCardKey,
  parseApprovalMessage,
  parseMatch,
  reasonError,
  ruleDescription,
  requestText,
  waited,
} from "./approvals";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import type { Approval, ApprovalRule, Question } from "./shared/session";

// Each file once: `l10n.t` asks for its bundle at every string.
const files = new Map<string, Record<string, any>>();
const readJson = (path: string) => {
  let content = files.get(path);
  if (!content) {
    content = JSON.parse(readFileSync(join(process.cwd(), path), "utf8"));
    files.set(path, content!);
  }
  return content!;
};
const manifest = readJson("extension/package.json");
const nlsEn = readJson("extension/package.nls.json");
const nlsKo = readJson("extension/package.nls.ko.json");

function l10nOf(setting: "en" | "ko"): L10n {
  const bundle = (language: "en" | "ko") => ({
    ...readJson(`extension/l10n/src/title.${language}.json`),
    ...readJson(`extension/l10n/src/approval.${language}.json`),
    ...readJson(`extension/l10n/src/statusbar.${language}.json`),
    ...readJson(`extension/l10n/src/common.${language}.json`),
  });
  const catalog = (language: "en" | "ko") =>
    readJson(`extension/webview/l10n/approval.${language}.json`);
  return new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle,
    catalog,
    loaded: () => undefined,
  });
}

const T0 = 1_797_000_000_000;

function approval(over: Partial<Approval> = {}): Approval {
  return {
    id: "a-0000000000000001",
    session: 7,
    episode: 3,
    workspace: "w1",
    host: "local",
    tool: "claude-code",
    kind: "command",
    toolName: "Bash",
    title: {
      code: "approval.title.run",
      args: { command: "npm install date-fns@4" },
      text: "Run npm install date-fns@4",
    },
    detail: { command: "npm install date-fns@4" },
    risk: [
      {
        id: "k1",
        kind: "network",
        severity: "warn",
        text: {
          code: "risk.network.command",
          args: { command: "npm install" },
          text: "Network command: npm install",
        },
        event: null,
        approval: "a-0000000000000001",
        path: null,
        command: null,
        at: T0,
      },
    ],
    state: "pending",
    decision: null,
    reason: null,
    rule: null,
    requested: T0,
    decided: null,
    decidedBy: null,
    seq: 5,
    ...over,
  };
}

const question: Question = {
  id: "q-12",
  session: 8,
  episode: null,
  question: "Which date library?",
  options: [{ label: "date-fns 3", value: "3" }],
  default: "3",
  why: null,
  key: null,
  state: "pending",
  answer: null,
  option: null,
  decision: null,
  seq: 6,
};

const rule: ApprovalRule = {
  id: "r-00000000000000a1",
  workspace: "w1",
  agent: "*",
  toolName: "Edit",
  match: { pathGlob: "src/**" },
  session: 7,
  risk: ["outside-write"],
  created: T0,
  seq: 4,
};

const pendingOf = (a: Approval, l10n: L10n): Pending => ({
  kind: "approval",
  host: "local",
  approval: a,
  title: l10n.coded(a.title),
});

/** The titles of a contributed command in English and Korean. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [nlsEn[key], nlsKo[key]];
}

describe("contributions", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of APPROVAL_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("puts the APPROVALS view third in the LEMON container, with an empty state", () => {
    const ids = manifest.contributes.views.lemon.map((v: { id: string }) => v.id);
    expect(ids.indexOf("lemon.approvals")).toBe(2);
    const welcome = manifest.contributes.viewsWelcome.find(
      (w: { view: string }) => w.view === "lemon.approvals",
    );
    expect(nlsEn[String(welcome.contents).replace(/^%|%$/g, "")]).toContain("[Open LEMON]");
  });

  it("binds alt+a and alt+d in the session window", () => {
    const keys = manifest.contributes.keybindings.filter((k: { command: string }) =>
      ["lemon.approve", "lemon.deny"].includes(k.command),
    );
    expect(
      keys
        .filter((k: { when: string }) => !k.when.includes("lemon.run"))
        .map((k: { key: string; when: string }) => [k.key, k.when]),
    ).toEqual([
      ["alt+a", "activeWebviewPanelId == 'lemon.session' && !inQuickOpen"],
      ["alt+d", "activeWebviewPanelId == 'lemon.session' && !inQuickOpen"],
    ]);
    // The argument tells the key from the palette, which calls a command without one (section 8.5).
    expect(keys.map((k: { args?: unknown }) => k.args)).toEqual(keys.map(() => ({ key: true })));
  });
});

describe("the rows, the status bar and the notification (section 6.7)", () => {
  it("shows the LEMON notes default and argument-based approval titles in both languages", () => {
    const noteRule: ApprovalRule = {
      ...rule,
      agent: "claude-code",
      toolName: "Bash",
      match: { lemonNotes: true },
    };
    const note = approval({
      title: {
        code: "approval.title.note",
        args: { key: "port", value: "8080" },
        text: "Note assumption: port = 8080",
      },
      detail: { command: '"/work/lemon-host" note --key port --value 8080' },
      risk: [],
    });
    const en = l10nOf("en");
    const ko = l10nOf("ko");
    expect(matchLabel(en, noteRule)).toBe("LEMON notes");
    expect(matchLabel(ko, noteRule)).toBe("LEMON 메모");
    // A rule for edits reads as the session window's list words it, not as a tool and a glob.
    const edits = { ...noteRule, toolName: "Edit", match: { pathGlob: "**" } };
    expect(matchLabel(en, edits)).toBe("Edits in every folder");
    expect(matchLabel(ko, edits)).toBe("모든 폴더의 파일 수정");
    expect(matchLabel(en, { ...edits, match: { pathGlob: "src/**" } })).toBe("Edits in src/");
    expect(matchLabel(en, { ...edits, match: { pathGlob: "*.md" } })).toBe(
      "Edits of files matching *.md",
    );
    expect(itemLabel(pendingOf(note, en))).toBe("Note assumption: port = 8080");
    expect(itemLabel(pendingOf(note, ko))).toBe("port를 8080으로 가정 기록");
    expect(notification(en, pendingOf(note, en), undefined).message).toBe(
      "Claude Code asks: Note assumption: port = 8080",
    );
    expect(notification(ko, pendingOf(note, ko), undefined).message).toBe(
      "Claude Code의 요청: port를 8080으로 가정 기록",
    );
    const many = approval({
      ...note,
      title: {
        code: "approval.title.notes",
        args: { count: 3, keys: "k1, k2, k3" },
        text: "Note 3 assumptions: k1, k2, k3",
      },
    });
    expect(itemLabel(pendingOf(many, en))).toBe("Note 3 assumptions: k1, k2, k3");
    expect(itemLabel(pendingOf(many, ko))).toBe("가정 3개 기록: k1, k2, k3");
  });

  it("writes the row of a pending request and of a question, in English and Korean", () => {
    const en = l10nOf("en");
    const item = pendingOf(approval(), en);
    expect(itemLabel(item)).toBe("npm install date-fns@4");
    expect(itemDescription(en, item, T0 + 42_000)).toBe("Claude Code · network · waiting 0:42");
    const q: Pending = { kind: "question", host: "local", question, tool: "codex", asked: T0 };
    expect(itemDescription(en, q, T0 + 61_000)).toBe("Codex · question · waiting 1:01");
    const ko = l10nOf("ko");
    expect(itemDescription(ko, pendingOf(approval(), ko), T0 + 42_000)).toBe(
      "Claude Code · 네트워크 · 0:42 대기 중",
    );
    const edit = pendingOf(
      approval({
        kind: "edit",
        toolName: "Edit",
        risk: [],
        title: { code: "approval.title.files", args: { count: 3 }, text: "Edit 3 files" },
        detail: {
          files: [
            { path: "a", added: 1, removed: 0 },
            { path: "b", added: 1, removed: 0 },
            { path: "c", added: 1, removed: 0 },
          ],
        },
      }),
      en,
    );
    expect(itemLabel(edit)).toBe("Edit 3 files");
    expect(itemDescription(en, edit, T0)).toBe("Claude Code · waiting 0:00");
  });

  it("counts approvals and questions in the status bar, hidden at 0", () => {
    const en = l10nOf("en");
    expect(requestText(en, 0, 0)).toBe("");
    expect(requestText(en, 1, 0)).toBe("$(shield) 1 approval");
    expect(requestText(en, 0, 1)).toBe("$(question) 1 question");
    expect(requestText(en, 3, 2)).toBe("$(shield) 3 approvals · $(question) 2 questions");
    expect(requestText(l10nOf("ko"), 2, 1)).toBe("$(shield) 승인 요청 2건 · $(question) 질문 1건");
  });

  it("writes the notification of section 6.7", () => {
    const en = l10nOf("en");
    expect(notification(en, pendingOf(approval(), en), "Add the monthly limit")).toEqual({
      message: "Claude Code asks to run npm install date-fns@4",
      detail: "Risk: network · Session: Add the monthly limit",
    });
    expect(notification(en, pendingOf(approval(), en), "**Add** the `monthly` limit").detail).toBe(
      "Risk: network · Session: Add the monthly limit",
    );
    const desktop = pendingOf(approval({ host: "3F2A", tool: "codex", risk: [] }), en);
    desktop.host = "3F2A";
    // A session without a title: its agent and the number of its newest episode, never its ID (7).
    expect(notification(en, desktop, undefined, 1234)).toEqual({
      message: "Codex on desktop asks to run npm install date-fns@4",
      detail: "Session: Codex #1234",
    });
    // Before its first episode, and of an older host.
    for (const none of [null, undefined])
      expect(notification(en, desktop, "", none).detail).toBe("Session: Codex");
    expect(notification(en, desktop, "Fix dates", 14).detail).toBe("Session: Fix dates");
  });

  it("writes the toast so that VS Code has one short line to show, risk and session named (K4-2, K4-3)", () => {
    const ko = l10nOf("ko");
    const asked = pendingOf(approval(), ko);
    expect(notification(ko, asked, "월별 한도 추가")).toEqual({
      message: "Claude Code의 실행 요청: npm install date-fns@4",
      detail: "위험: 네트워크 · 세션: 월별 한도 추가",
    });
    // The host's title of the session of unlinked MCP calls is English: it is said in Korean, and
    // it is labelled as a session, so it does not read as a second risk.
    expect(notification(ko, asked, "Unlinked MCP calls").detail).toBe(
      "위험: 네트워크 · 세션: 연결되지 않은 MCP 호출",
    );
    const en = l10nOf("en");
    expect(notification(en, pendingOf(approval(), en), "Unlinked MCP calls").detail).toBe(
      "Risk: network · Session: Unlinked MCP calls",
    );
    const edit = approval({
      kind: "edit",
      detail: {
        files: ["a.ts", "b.ts", "c.ts"].map((path) => ({ path, added: 1, removed: 0 })),
      },
      title: { code: "approval.title.files", args: { count: 3 }, text: "Edit 3 files" },
      risk: [],
    });
    expect(notification(ko, pendingOf(edit, ko), undefined, 14)).toEqual({
      message: "Claude Code의 수정 요청: 파일 3개",
      detail: "세션: Claude Code #14",
    });
    // No word the person reads after a request is a bare session title beside a risk.
    for (const t of [notification(en, asked, "x").detail, notification(ko, asked, "x").detail])
      expect(t).toMatch(/^(Risk|위험): .+ · (Session|세션): /);
  });

  it("says what the command of a request does, as its card does, and guesses nothing (A29)", () => {
    const does = [
      { code: "approval.does.delete.one", args: { path: "src" }, text: "Deletes src" },
      { code: "approval.does.create.one", args: { path: "b.txt" }, text: "Creates b.txt" },
    ];
    const asked = (over: Partial<Approval>, more: object) =>
      approval({ ...over, detail: { command: "rm -r src", ...more } });
    const said = (item: Approval, language: "en" | "ko" = "en") =>
      notification(l10nOf(language), pendingOf(item, l10nOf(language)), "x").detail;
    expect(said(asked({ risk: [] }, { does }))).toBe("Deletes src · Creates b.txt · Session: x");
    expect(said(asked({ risk: [] }, { does }), "ko")).toBe("src 삭제 · b.txt 생성 · 세션: x");
    expect(said(asked({}, { does }))).toBe(
      "Deletes src · Creates b.txt · Risk: network · Session: x",
    );
    // A command no rule knows, and a host that does not say.
    expect(said(asked({ risk: [] }, { does: [] }))).toBe("Session: x");
    expect(said(asked({ risk: [] }, {}))).toBe("Session: x");
  });

  it("orders requests oldest first and writes waiting times", () => {
    const en = l10nOf("en");
    const a = pendingOf(approval({ id: "a-0000000000000002", requested: T0 + 5 }), en);
    const b = pendingOf(approval({ id: "a-0000000000000003", requested: T0 }), en);
    expect(oldestFirst([a, b]).map((p) => (p.kind === "approval" ? p.approval.id : ""))).toEqual([
      "a-0000000000000003",
      "a-0000000000000002",
    ]);
    expect(waited(3_725_000)).toBe("1:02:05");
  });

  it("describes rules and builds the tree: requests, then Rules <n> with each rule", () => {
    const en = l10nOf("en");
    expect(ruleDescription(en, rule)).toBe("all agents · session 7 · also when: outside the repo");
    const approvals = {
      pending: [pendingOf(approval(), en)],
      sessionInfo: () => undefined,
      rules: [rule],
    } as unknown as Approvals;
    const tree = new ApprovalsTree(approvals, en);
    const top = tree.getChildren();
    expect(top.map((n) => [n.label, n.contextValue])).toEqual([
      [expect.stringMatching(/^\d+(:\d{2}){1,2} · npm install date-fns@4$/), "lemon.approval"],
      ["Rules 1", "lemon.rules"],
    ]);
    expect(top[0]).toBeInstanceOf(PendingItem);
    expect(top[0]?.description).toBe("Claude Code");
    const actions = manifest.contributes.menus["view/item/context"].filter(
      (entry: { when: string; group: string }) =>
        entry.when.includes("lemon.approvals") &&
        entry.when.includes("approval|question") &&
        entry.group.startsWith("inline"),
    );
    expect(actions.map((entry: { command: string }) => entry.command)).toEqual([
      "lemon.approve",
      "lemon.deny",
    ]);
    // The row leads with how long it waits and what is asked; the risk is the icon (a network
    // command has the globe of the mockup) and the tooltip's words, the tool the description.
    const row = new PendingItem(pendingOf(approval(), en), en, T0 + 42_000, 14);
    expect(row.label).toBe("0:42 · npm install date-fns@4");
    expect(row.description).toBe("Claude Code");
    expect(row.iconPath).toMatchObject({ id: "globe" });
    // The tooltip and the accessible name say it as a sentence, with the command first.
    expect(row.tooltip).toBe(
      "npm install date-fns@4, waiting for 42 seconds\nClaude Code #14 · network",
    );
    // Without an episode, or of an older host: the agent alone, never the session's ID.
    for (const none of [null, undefined])
      expect(new PendingItem(pendingOf(approval(), en), en, T0 + 42_000, none).tooltip).toBe(
        "npm install date-fns@4, waiting for 42 seconds\nClaude Code · network",
      );
    expect(row.accessibilityInformation).toEqual({
      label: "npm install date-fns@4, waiting for 42 seconds, Claude Code, network",
    });
    const words = (ms: number, language: "en" | "ko" = "en") =>
      itemSentence(l10nOf(language), pendingOf(approval(), l10nOf(language)), T0 + ms);
    expect(words(1000)).toBe("npm install date-fns@4, waiting for 1 second");
    expect(words(60_000)).toBe("npm install date-fns@4, waiting for 1 minute");
    expect(words(3_599_000)).toBe("npm install date-fns@4, waiting for 59 minutes");
    expect(words(7_200_000)).toBe("npm install date-fns@4, waiting for 2 hours");
    expect(words(42_000, "ko")).toBe("npm install date-fns@4, 42초째 대기 중");
    // Nothing stands before the time: the row starts where `Rules 1` and the other rows start.
    for (const [ms, time] of [
      [9_000, "0:09"],
      [600_000, "10:00"],
      [3_725_000, "1:02:05"],
    ] as const)
      expect(new PendingItem(pendingOf(approval(), en), en, T0 + ms).label).toBe(
        `${time} · npm install date-fns@4`,
      );
    // VS Code cuts a row at its end: the time is at its start, where a narrow side bar and the
    // inline Approve and Deny of the selected row never cut it (P2-10); the tooltip gives the
    // whole request.
    const long = approval();
    long.detail.command = "npm install --save-dev typescript eslint prettier";
    const cut = new PendingItem(pendingOf(long, en), en, T0 + 4_000);
    expect(cut.label).toBe("0:04 · npm install --save-dev typescript eslin…");
    expect((cut.label as string).length).toBeLessThanOrEqual("00:04 · ".length + ROW_ASK_MAX);
    expect(String(cut.tooltip)).toContain("npm install --save-dev typescript eslint prettier");
    // An agent's question and its note say plain words; a command keeps every character.
    const asks: Pending = {
      kind: "question",
      host: "local",
      question: { ...question, question: "Which **date** library for `src/**`?" },
      tool: "codex",
      asked: T0,
    };
    expect(new PendingItem(asks, en, T0 + 4_000).label).toBe(
      "0:04 · Which date library for src/**?",
    );
    expect(itemSentence(en, asks, T0 + 4_000)).toBe(
      "Which date library for src/**?, waiting for 4 seconds",
    );
    expect(notification(en, asks, "Pick a **date** library")).toEqual({
      message: "Codex asks: Which date library for src/**?",
      detail: "Session: Pick a date library",
    });
    const noted = approval({
      title: {
        code: "approval.title.note",
        args: { key: "port", value: "**8080**" },
        text: "Note assumption: port = **8080**",
      },
      detail: { command: '"/work/lemon-host" note --key port --value **8080**' },
      risk: [],
    });
    expect(itemLabel(pendingOf(noted, en))).toBe("Note assumption: port = 8080");
    expect(notification(en, pendingOf(noted, en), undefined).message).toBe(
      "Claude Code asks: Note assumption: port = 8080",
    );
    const marks = approval();
    marks.detail.command = "echo `date` **bold** _x_";
    expect(itemLabel(pendingOf(marks, en))).toBe("echo `date` **bold** _x_");
    expect(notification(en, pendingOf(marks, en), undefined).message).toBe(
      "Claude Code asks to run echo `date` **bold** _x_",
    );
    const quiet = approval({ risk: [] });
    expect(new PendingItem(pendingOf(quiet, en), en, T0 + 42_000).iconPath).not.toMatchObject({
      id: "globe",
    });
    expect(top[1]).toBeInstanceOf(RulesNode);
    const rules = tree.getChildren(top[1]);
    expect(rules[0]).toBeInstanceOf(RuleItem);
    expect(rules.map((r) => [r.label, r.description])).toEqual([
      ["Edits in src/", "all agents · session 7 · also when: outside the repo"],
    ]);
    const empty = new ApprovalsTree({ pending: [], rules: [] } as unknown as Approvals, en);
    expect(empty.getChildren()).toEqual([]);
  });

  it("keeps the seq and language of each root it served, empty or not, not of a rule list", () => {
    let setting: "en" | "ko" = "en";
    const l10n = new L10n({
      displayLanguage: () => "en",
      setting: () => setting,
      bundle: (language) => readJson(`extension/l10n/src/approval.${language}.json`),
      catalog: (language) => readJson(`extension/webview/l10n/approval.${language}.json`),
      loaded: () => undefined,
    });
    const approvals = { pending: [], rules: [rule] } as unknown as Approvals;
    const tree = new ApprovalsTree(approvals, l10n);
    expect(tree.served).toBeUndefined();
    const top = tree.getChildren();
    expect(tree.served).toEqual({ seq: 1, language: "en" });
    tree.getChildren(top[0]);
    expect(tree.served).toEqual({ seq: 1, language: "en" });
    setting = "ko";
    l10n.refresh();
    expect(tree.getChildren().map((n) => n.label)).toEqual(["규칙 1"]);
    expect(tree.served).toEqual({ seq: 2, language: "ko" });
    const empty = new ApprovalsTree({ pending: [], rules: [] } as unknown as Approvals, l10n);
    expect(empty.getChildren()).toEqual([]);
    expect(empty.served).toEqual({ seq: 1, language: "ko" });
  });
});

describe("the messages of section 23.3", () => {
  it("accepts the four messages and maps them to their host methods", () => {
    const approve = parseApprovalMessage({
      type: "approve",
      host: "local",
      approval: "a-0000000000000001",
      decision: "deny",
      reason: "use date-fns 3",
    });
    expect(approve && methodOf(approve)).toEqual({
      method: "approval.decide",
      params: { approval: "a-0000000000000001", decision: "deny", reason: "use date-fns 3" },
    });
    const always = parseApprovalMessage({
      type: "approve",
      host: "local",
      approval: "a-0000000000000001",
      decision: "allowAlways",
      rule: {
        match: { commandPrefix: ["npm", "install"] },
        agent: "claude-code",
        session: null,
        risk: ["network"],
      },
    });
    expect(always && methodOf(always).params.rule).toEqual({
      match: { commandPrefix: ["npm", "install"] },
      agent: "claude-code",
      session: null,
      risk: ["network"],
    });
    const save = parseApprovalMessage({ type: "saveRule", host: "local", rule });
    expect(save && methodOf(save)).toEqual({
      method: "approval.saveRule",
      params: {
        rule: {
          id: rule.id,
          workspace: "w1",
          agent: "*",
          toolName: "Edit",
          match: { pathGlob: "src/**" },
          session: 7,
          risk: ["outside-write"],
        },
      },
    });
    const remove = parseApprovalMessage({ type: "removeRule", host: "local", rule: rule.id });
    expect(remove && methodOf(remove)).toEqual({
      method: "approval.removeRule",
      params: { rule: rule.id },
    });
    const answer = parseApprovalMessage({
      type: "answer",
      host: "local",
      question: "q-12",
      option: 0,
    });
    expect(answer && methodOf(answer)).toEqual({
      method: "question.answer",
      params: { question: "q-12", option: 0 },
    });
  });

  it("refuses what does not validate", () => {
    const base = {
      type: "approve",
      host: "local",
      approval: "a-0000000000000001",
      decision: "deny",
    };
    for (const bad of [
      { ...base, approval: "a-1" },
      { ...base, decision: "maybe" },
      { ...base, reason: "x".repeat(501) },
      { ...base, decision: "allow", reason: "a reason only goes with Deny" },
      {
        ...base,
        decision: "allow",
        rule: { match: { any: true }, agent: "*", session: null, risk: [] },
      },
      {
        ...base,
        decision: "allowAlways",
        rule: { match: { pathGlob: "../x" }, agent: "*", session: null, risk: [] },
      },
      {
        ...base,
        decision: "allowAlways",
        rule: { match: { any: true }, agent: "gemini", session: null, risk: [] },
      },
      {
        ...base,
        decision: "allowAlways",
        rule: { match: { any: true }, agent: "*", session: null, risk: ["git-force"] },
      },
      { ...base, extra: 1 },
      { type: "removeRule", host: "local", rule: "../x" },
      { type: "answer", host: "local", question: "q-12" },
      { type: "answer", host: "local", question: "q-12", option: 0, dismiss: true },
      { type: "answer", host: "local", question: "q-12", answer: "   " },
      { type: "saveRule", host: "local", rule: { ...rule, id: "x" } },
      { type: "send", host: "local" },
      null,
    ]) {
      expect(parseApprovalMessage(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("reuses the change ID of a repeated action and makes a new one for another", () => {
    let n = 0;
    const ids = new ChangeIds(() => `c${++n}`);
    const params = { approval: "a-0000000000000001", decision: "allow" };
    expect(ids.of("approval.decide", params)).toBe("c1");
    expect(ids.of("approval.decide", { ...params })).toBe("c1");
    expect(ids.of("approval.decide", { ...params, decision: "deny" })).toBe("c2");
  });

  it("validates a reason and the text of a rule's match", () => {
    const en = l10nOf("en");
    expect(reasonError(en, "x".repeat(500))).toBeUndefined();
    expect(reasonError(en, "x".repeat(501))).toBe("The reason must be at most 500 characters.");
    expect(parseMatch({ commandPrefix: ["npm"] }, " npm  test ")).toEqual({
      commandPrefix: ["npm", "test"],
    });
    expect(parseMatch({ commandPrefix: ["npm"] }, "")).toBeNull();
    expect(parseMatch({ pathGlob: "src/**" }, "C:\\x\\**")).toBeNull();
    expect(parseMatch({ pathGlob: "src/**" }, "src\\budget\\**")).toEqual({
      pathGlob: "src/budget/**",
    });
  });
});

describe("the controller against a host", () => {
  type Call = { method: string; params: Record<string, unknown> };
  let calls: Call[];
  let pending: Approval[];
  let questions: Question[];

  function lemonWith(client: object | null): Lemon {
    return {
      context: {} as never,
      log: { line: () => undefined } as never,
      service: {
        client,
        status: "connected",
        stateList: () => [
          { id: "w1", sessions: new Map([[7, { actor: "claude-code", title: "Add the limit" }]]) },
        ],
      } as never,
      l10n: l10nOf("en"),
      openWindow: vi.fn(),
      registerWindowCommands: () => [],
    };
  }

  const host = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      switch (method) {
        case "approval.list":
          return { approvals: pending };
        case "question.list":
          return { questions };
        case "approval.rules":
          return { rules: [rule] };
        case "approval.configure":
          return { alwaysAsk: params.alwaysAsk };
        case "approval.decide":
          return { ...pending[0], state: "approved" };
        default:
          return {};
      }
    },
  };

  beforeEach(() => {
    calls = [];
    pending = [];
    questions = [];
    ui.info = [];
    ui.warnings = [];
    ui.inputs = [];
    ui.answer = undefined;
    ui.pick = undefined;
    ui.input = undefined;
    ui.focused = false;
    ui.tabs = false;
    ui.alwaysAsk = true;
  });

  it("configures the host once per connection and on every change of the setting", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    await approvals.refresh();
    ui.alwaysAsk = false;
    await approvals.configure(true);
    const configure = calls.filter((c) => c.method === "approval.configure");
    expect(configure.map((c) => c.params.alwaysAsk)).toEqual([true, false]);
    expect(configure.every((c) => typeof c.params.change === "string")).toBe(true);
    expect(new Set(configure.map((c) => c.params.change)).size).toBe(2);
  });

  it("rewrites the rows in the chosen language at once, before the host answers a reload", async () => {
    let setting: "en" | "ko" = "en";
    const l10n = new L10n({
      displayLanguage: () => "en",
      setting: () => setting,
      bundle: (language) => readJson(`extension/l10n/src/approval.${language}.json`),
      catalog: (language) => readJson(`extension/webview/l10n/approval.${language}.json`),
      loaded: () => undefined,
    });
    pending = [
      approval({
        kind: "edit",
        toolName: "Edit",
        risk: [],
        title: { code: "approval.title.files", args: { count: 3 }, text: "Edit 3 files" },
        detail: { files: [{ path: "a", added: 1, removed: 0 }] },
      }),
    ];
    const approvals = new Approvals({ ...lemonWith(host), l10n });
    await approvals.refresh();
    const tree = new ApprovalsTree(approvals, l10n);
    const words = () =>
      tree.getChildren().map((n) => `${String(n.label)} | ${String(n.description ?? "")}`);
    expect(words()[0]).toMatch(/^\d+(:\d{2}){1,2} · Edit 3 files \| Claude Code$/);
    expect(words()[1]).toBe("Rules 1 | ");
    let fired = 0;
    approvals.onDidChange(() => (fired += 1));
    setting = "ko";
    l10n.refresh();
    approvals.relocalize();
    expect(fired).toBe(1);
    expect(words()[0]).toMatch(/^\d+(:\d{2}){1,2} · 파일 3개 수정 \| Claude Code$/);
    expect(words()[1]).toBe("규칙 1 | ");
    const rules = tree.getChildren().at(-1) as RulesNode;
    expect(tree.getChildren(rules).map((r) => String(r.description))).toEqual([
      "모든 에이전트 · 세션 7 · 다음 경우에도: 저장소 밖",
    ]);
  });

  it("lists the pending request of a driven session above Rules, and opens that session on its card (G8-EDITORPOL-1 P1-8)", async () => {
    pending = [approval({ session: 7 })];
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    // The tree reads the host's `approval.list { state: "pending" }`, not the window's session rows.
    expect(calls.find((c) => c.method === "approval.list")?.params).toEqual({ state: "pending" });
    const tree = new ApprovalsTree(approvals, l10nOf("en"));
    const top = tree.getChildren();
    expect(top.map((n) => n.label)).toEqual([
      expect.stringMatching(/^\d+(:\d{2}){1,2} · npm install date-fns@4$/),
      "Rules 1",
    ]);
    expect((top[0] as PendingItem).command).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [
        {
          selection: { host: "local", session: 7 },
          focus: { request: "a-0000000000000001" },
        },
      ],
    });
    // With nothing pending in the host the root is only the rules, whatever a session row says.
    pending = [];
    await approvals.refresh();
    expect(tree.getChildren().map((n) => n.label)).toEqual(["Rules 1"]);
  });

  it("announces the queue once on connecting, then one notification per session", async () => {
    pending = [approval(), approval({ id: "a-0000000000000002", requested: T0 + 1 })];
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    expect(ui.info.map((i) => i.message)).toEqual(["2 requests are waiting for you"]);
    expect(ui.info[0]?.items).toEqual(["Open LEMON"]);
    expect(ui.warnings).toEqual([]);
    expect(approvals.pending).toHaveLength(2);
    // Two new requests of one session: one notification; another session gets its own.
    pending = [
      ...pending,
      approval({ id: "a-0000000000000003", requested: T0 + 2 }),
      approval({ id: "a-0000000000000004", requested: T0 + 3 }),
      approval({ id: "a-0000000000000005", session: 9, requested: T0 + 4, risk: [] }),
    ];
    await approvals.refresh();
    expect(ui.warnings.map((w) => [w.message, w.detail, w.items])).toEqual([
      [
        "Claude Code asks to run npm install date-fns@4 · Risk: network · Session: Add the limit",
        undefined,
        ["Open session", "Deny", "Always allow…", "Approve"],
      ],
      [
        "Claude Code asks to run npm install date-fns@4 · Session: Claude Code",
        undefined,
        ["Open session", "Deny", "Always allow…", "Approve"],
      ],
    ]);
  });

  it("announces the next request of a session once the first was answered (S3)", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    const [first, second, third] = [1, 2, 3].map((n) =>
      approval({
        id: `a-000000000000000${n}`,
        requested: T0 + n,
        detail: { command: `npm run step-${n}` },
      }),
    ) as [Approval, Approval, Approval];
    const told = () => ui.warnings.map((w) => /step-\d/.exec(w.message)?.[0]);
    pending = [first];
    await approvals.refresh();
    expect(told()).toEqual(["step-1"]);
    // More wait behind it: one notification per session, and none again for the same request.
    pending = [first, second, third];
    await approvals.refresh();
    await approvals.refresh();
    expect(told()).toEqual(["step-1"]);
    // Answered here, in the window or by the agent giving it up: the oldest that waits is next.
    pending = [second, third];
    await approvals.refresh();
    await approvals.refresh();
    expect(told()).toEqual(["step-1", "step-2"]);
    pending = [third];
    await approvals.refresh();
    expect(told()).toEqual(["step-1", "step-2", "step-3"]);
    pending = [];
    await approvals.refresh();
    expect(told()).toHaveLength(3);
  });

  it("announces the next of a session whose requests the queue notification told of (S3)", async () => {
    const waiting = [
      approval(),
      approval({ id: "a-0000000000000002", requested: T0 + 1 }),
      approval({ id: "a-0000000000000003", session: 9, requested: T0 + 2 }),
    ];
    pending = waiting;
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    expect(ui.info).toHaveLength(1);
    expect(ui.warnings).toEqual([]);
    pending = waiting.slice(1);
    await approvals.refresh();
    // Only the session where something was decided: the other's request was told of already.
    expect(ui.warnings).toHaveLength(1);
    expect(ui.warnings[0]?.message).toContain("Session: Add the limit");
  });

  it("does not announce what the person sees in the session window, but what waits after it", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    ui.focused = true;
    ui.tabs = true;
    pending = [approval(), approval({ id: "a-0000000000000002", requested: T0 + 1 })];
    await approvals.refresh();
    expect(ui.warnings).toEqual([]);
    ui.focused = false;
    await approvals.refresh();
    expect(ui.warnings).toEqual([]);
    pending = pending.slice(1);
    await approvals.refresh();
    expect(ui.warnings).toHaveLength(1);
  });

  it("Always allow… of the notification opens the window on this request's rule form (R4)", async () => {
    for (const [language, button] of [
      ["en", "Always allow…"],
      ["ko", "항상 허용…"],
    ] as const) {
      const lemon = { ...lemonWith(host), l10n: l10nOf(language) };
      const approvals = new Approvals(lemon);
      pending = [];
      await approvals.refresh();
      pending = [approval()];
      ui.answer = button;
      await approvals.refresh();
      await vi.waitFor(() => expect(lemon.openWindow).toHaveBeenCalled());
      expect(lemon.openWindow).toHaveBeenCalledWith({
        selection: { host: "local", session: 7 },
        focus: { request: "a-0000000000000001", alwaysAllow: true },
      });
      // The form is where the rule is chosen: the notification decides nothing itself.
      expect(calls.filter((c) => c.method === "approval.decide")).toEqual([]);
      expect(ui.warnings.at(-1)?.items).toContain(button);
    }
  });

  it("Always allow… of a request that ended says so and opens nothing", async () => {
    const lemon = lemonWith(host);
    const approvals = new Approvals(lemon);
    await approvals.refresh();
    let press: (button: string) => void = () => undefined;
    ui.answer = new Promise<string>((resolve) => (press = resolve));
    pending = [approval()];
    await approvals.refresh();
    ui.answer = undefined;
    pending = [];
    press("Always allow…");
    await vi.waitFor(() => expect(ui.info).toHaveLength(1));
    expect(ui.info[0]?.message).toBe(l10nOf("en").t("approvals.gone"));
    expect(lemon.openWindow).not.toHaveBeenCalled();
  });

  it("has no Always allow… for a question, which has no rule", async () => {
    const lemon = lemonWith(host);
    const approvals = new Approvals(lemon);
    await approvals.refresh();
    questions = [question];
    ui.answer = "Open session";
    await approvals.refresh();
    expect(ui.warnings.map((w) => w.items)).toEqual([["Open session"]]);
    await vi.waitFor(() =>
      expect(lemon.openWindow).toHaveBeenCalledWith({
        selection: { host: "local", session: 8 },
        focus: { request: "q-12" },
      }),
    );
  });

  it("has no Always allow… for a command no rule answers again (A28)", async () => {
    const lemon = lemonWith(host);
    const approvals = new Approvals(lemon);
    await approvals.refresh();
    const command = "npm test 2>&1 | tail";
    pending = [approval({ id: "a-00000000000000d1", detail: { command, words: null } })];
    await approvals.refresh();
    expect(ui.warnings.map((w) => w.items)).toEqual([["Open session", "Deny", "Approve"]]);
  });

  it("counts a question's waiting time from when it was asked, also after a reload (N10)", async () => {
    const asked = Date.now() - 300_000;
    questions = [{ ...question, asked }];
    // A reload of the window: a new controller that has seen nothing yet.
    for (let reload = 0; reload < 2; reload += 1) {
      const approvals = new Approvals(lemonWith(host));
      await approvals.refresh();
      expect(approvals.pending[0]).toMatchObject({ kind: "question", asked });
      const row = new ApprovalsTree(approvals, l10nOf("en")).getChildren()[0];
      expect(String(row?.label)).toMatch(/^5:0\d · /);
    }
  });

  it("keeps the words of a Korean toast whole, so VS Code breaks it only at a space (K4-2)", async () => {
    const approvals = new Approvals({ ...lemonWith(host), l10n: l10nOf("ko") });
    await approvals.refresh();
    pending = [approval()];
    await approvals.refresh();
    const shown = ui.warnings.at(-1)?.message ?? "";
    expect(shown).toContain("\u2060");
    expect(shown.replaceAll("\u2060", "")).toBe(
      "Claude Code의 실행 요청: npm install date-fns@4 · 위험: 네트워크 · 세션: Add the limit",
    );
    // No Korean word is broken in the middle, and the risk is a clause of its own.
    expect(shown).toMatch(/위\u2060험: 네\u2060트\u2060워\u2060크/);
  });

  it("Approve from the notification decides the request once", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    pending = [approval()];
    ui.answer = "Approve";
    await approvals.refresh();
    await vi.waitFor(() => expect(calls.some((c) => c.method === "approval.decide")).toBe(true));
    const decide = calls.filter((c) => c.method === "approval.decide");
    expect(decide).toHaveLength(1);
    expect(decide[0]?.params).toMatchObject({ approval: "a-0000000000000001", decision: "allow" });
  });

  it("lemon.deny from the palette shows the oldest request first and sends the reason", async () => {
    pending = [
      approval({ id: "a-0000000000000002", requested: T0 + 9 }),
      approval({ requested: T0 }),
    ];
    const approvals = new Approvals(lemonWith(host));
    let shown: string[] = [];
    ui.pick = (items) => {
      shown = items.map(
        (i) => i.label + " | " + (i as { description?: string }).description?.split(" · ")[0],
      );
      return items[0];
    };
    ui.input = "  use date-fns 3 ";
    await approvals.denyCommand(undefined);
    expect(shown).toHaveLength(2);
    expect(ui.inputs[0]?.title).toBe("Deny: Run npm install date-fns@4");
    expect(ui.inputs[0]?.validate?.("x".repeat(501))).toBe(
      "The reason must be at most 500 characters.",
    );
    const decide = calls.filter((c) => c.method === "approval.decide");
    expect(decide.map((c) => [c.params.approval, c.params.decision, c.params.reason])).toEqual([
      ["a-0000000000000001", "deny", "use date-fns 3"],
    ]);
    // Escape in the reason box denies nothing.
    ui.input = undefined;
    await approvals.denyCommand(undefined);
    expect(calls.filter((c) => c.method === "approval.decide")).toHaveLength(1);
  });

  it("asks a question in plain words: its title, its options and the box of a typed answer", async () => {
    questions = [
      {
        ...question,
        session: 7,
        question: "Which **date** library?",
        options: [
          { label: "`date-fns` 3", value: "3" },
          { label: "**", value: "marks" },
        ],
      },
    ];
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    const labels: string[][] = [];
    ui.pick = (items) => {
      labels.push(items.map((i) => i.label));
      // First the option, then a typed answer.
      return labels.length === 1 ? items[0] : items[2];
    };
    ui.input = "4";
    const item = approvals.pending[0] as Extract<Pending, { kind: "question" }>;
    await approvals.answer(item);
    await approvals.answer(item);
    expect(labels[0]).toEqual([
      "date-fns 3 (default)",
      "**",
      "Type an answer…",
      "Let the agent decide",
    ]);
    expect(ui.inputs[0]?.prompt).toBe("Your answer to: Which date library?");
    // The agent gets the option it gave, not the words shown for it.
    expect(calls.filter((c) => c.method === "question.answer").map((c) => c.params)).toMatchObject([
      { question: "q-12", option: 0 },
      { question: "q-12", answer: "4" },
    ]);
  });

  it("names the session and the agent of a request whose session the journal read has not brought yet", async () => {
    const known: Record<number, object> = {
      21: { session: { id: 21, actor: "codex", title: "Speed up the report" } },
    };
    const first = {
      call: async (method: string, params: Record<string, unknown>) => {
        if (method !== "session.show") return host.call(method, params);
        calls.push({ method, params });
        const found = known[params.session as number];
        if (!found) throw new Error("Unknown session.");
        return found;
      },
    };
    const approvals = new Approvals(lemonWith(first));
    await approvals.refresh();
    pending = [approval({ session: 21, tool: "codex" }), approval({ id: "a-7", session: 7 })];
    questions = [{ ...question, session: 21 }];
    await approvals.refresh();
    await vi.waitFor(() => expect(ui.warnings).toHaveLength(2));
    expect(ui.warnings.map((shown) => shown.message.split(" · Session: ")[1]).sort()).toEqual([
      "Add the limit",
      "Speed up the report",
    ]);
    expect(approvals.pending.find((p) => p.kind === "question")).toMatchObject({ tool: "codex" });
    // Only what is not known is asked for, once.
    await approvals.refresh();
    expect(calls.filter((c) => c.method === "session.show").map((c) => c.params)).toEqual([
      { session: 21 },
    ]);
    // A session no host knows is named by its agent, and its request is announced all the same.
    pending = [...pending, approval({ id: "a-22", session: 22 })];
    await approvals.refresh();
    await vi.waitFor(() => expect(ui.warnings).toHaveLength(3));
    expect(ui.warnings[2]?.message).toMatch(/ · Session: Claude Code$/);
    // One without a title yet has the number of its episode.
    known[23] = { session: { id: 23, actor: "codex", title: "", number: 14 } };
    pending = [...pending, approval({ id: "a-23", session: 23, tool: "codex" })];
    await approvals.refresh();
    await vi.waitFor(() => expect(ui.warnings).toHaveLength(4));
    expect(ui.warnings[3]?.message).toMatch(/ · Session: Codex #14$/);
    const rows = new ApprovalsTree(approvals, l10nOf("en")).getChildren();
    const tips = rows.filter((r) => r instanceof PendingItem).map((r) => String(r.tooltip));
    expect(tips.find((tip) => tip.includes("Codex #14"))).toBeTruthy();
    expect(tips.join("\n")).not.toMatch(/#(7|21|22|23)\b/);
  });

  it("gives alt+a and alt+d to the card of the session window; the palette and a window without a card ask first (B04)", async () => {
    pending = [approval()];
    const approvals = new Approvals(lemonWith(host));
    const picks: string[] = [];
    ui.pick = (items) => {
      picks.push(items[0]!.label);
      return undefined;
    };
    const keys: string[] = [];
    let card = true;
    const taken = onCardKey(async (key) => {
      keys.push(key);
      return card;
    });
    await approvals.approveCommand({ key: true });
    await approvals.denyCommand({ key: true });
    expect(keys).toEqual(["approve", "deny"]);
    expect(picks).toEqual([]);

    // The palette runs the command without the key's argument: the quick pick, card or no card.
    await approvals.approveCommand(undefined);
    await approvals.denyCommand(undefined);
    expect(keys).toEqual(["approve", "deny"]);
    expect(picks).toHaveLength(2);

    // The window shows no card, and later there is no window: the key asks as the palette does.
    card = false;
    await approvals.approveCommand({ key: true });
    expect(keys).toEqual(["approve", "deny", "approve"]);
    taken.dispose();
    await approvals.denyCommand({ key: true });
    expect(keys).toHaveLength(3);
    expect(picks).toHaveLength(4);
    expect(calls.filter((c) => c.method === "approval.decide")).toEqual([]);
    expect(ui.inputs).toEqual([]);
  });

  it("lemon.approve on a question answers it, lemon.deny dismisses it", async () => {
    questions = [question];
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    const item = approvals.pending[0];
    expect(item?.kind).toBe("question");
    ui.pick = (items) => items[0];
    await approvals.approveCommand({ host: "local", question: "q-12" });
    await approvals.denyCommand({ host: "local", question: "q-12" });
    const answers = calls.filter((c) => c.method === "question.answer").map((c) => c.params);
    expect(answers).toEqual([
      expect.objectContaining({ question: "q-12", option: 0 }),
      expect.objectContaining({ question: "q-12", dismiss: true }),
    ]);
  });

  it("removes and edits a rule from its row", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.refresh();
    await approvals.removeRule(rule.id);
    ui.input = "src/budget/**";
    ui.pick = (items) => items.find((i) => (i as { agent?: string }).agent === "codex") ?? items[1];
    await approvals.editRule(rule.id);
    const removed = calls.find((c) => c.method === "approval.removeRule");
    expect(removed?.params).toMatchObject({ rule: rule.id });
    const saved = calls.find((c) => c.method === "approval.saveRule");
    expect(saved?.params.rule).toMatchObject({
      id: rule.id,
      match: { pathGlob: "src/budget/**" },
      agent: "codex",
    });
  });

  it("does not run a message of another host here", async () => {
    const approvals = new Approvals(lemonWith(host));
    await approvals.run({ type: "removeRule", host: "3F2A", rule: rule.id });
    expect(calls.filter((c) => c.method === "approval.removeRule")).toEqual([]);
    expect(ui.warnings.map((w) => w.message)).toEqual([
      "Requests of 3F2A are answered in its own connection.",
    ]);
  });
});

describe("desktop's requests (S3, sections 6.7 and 15.4)", () => {
  type Call = { method: string; params: Record<string, unknown> };
  const DESKTOP = "3F2A";
  const AHEAD = 60_000;
  let calls: Call[];
  let here: Approval[];
  let there: Approval[];
  let kicked: number;
  const link = { state: "connected", clockOffsetMs: AHEAD as number | null };
  const lastOf: Record<string, number> = {};

  const answers = (list: () => Approval[], desktop: boolean) => ({
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method: desktop ? `desktop:${method}` : method, params });
      if (method === "approval.list") return { approvals: list() };
      if (method === "question.list") return { questions: [] };
      if (method === "approval.rules") return { rules: [] };
      return {};
    },
  });
  const remote = {
    id: DESKTOP,
    link,
    watch: {
      lastOf,
      sessions: new Map([["w9", new Map([[7, { actor: "codex", title: "Over there" }]])]]),
    },
    client: () => answers(() => there, true),
    kick: () => (kicked += 1),
  };
  const openWindow = vi.fn();
  const lemon = (language: "en" | "ko" = "en") =>
    ({
      context: {},
      log: { line: () => undefined },
      service: {
        client: local,
        status: "connected",
        stateList: () => [
          { id: "w1", sessions: new Map([[7, { actor: "claude-code", title: "Add the limit" }]]) },
        ],
      },
      l10n: l10nOf(language),
      openWindow,
      registerWindowCommands: () => [],
    }) as unknown as Lemon;
  const local = answers(() => here, false);
  const from = (over: Partial<Approval> = {}) =>
    approval({ id: "a-00000000000000d1", host: DESKTOP, tool: "codex", risk: [], ...over });
  const controller = (language: "en" | "ko" = "en") =>
    new Approvals(lemon(language), () => remote as never);

  beforeEach(() => {
    calls = [];
    here = [];
    there = [];
    kicked = 0;
    link.state = "connected";
    for (const key of Object.keys(lastOf)) delete lastOf[key];
    openWindow.mockClear();
    ui.info = [];
    ui.warnings = [];
    ui.answer = undefined;
    ui.focused = false;
  });

  it("lists, counts and announces them as desktop's", async () => {
    const approvals = controller();
    await approvals.refresh();
    here = [approval({ requested: T0 + 5 })];
    there = [from({ requested: T0 + AHEAD })];
    await approvals.refresh();
    expect(approvals.pending.map((item) => item.host)).toEqual([DESKTOP, "local"]);
    const tree = new ApprovalsTree(approvals, l10nOf("en"));
    expect(
      tree
        .getChildren()
        .filter((row) => row instanceof PendingItem)
        .map((row) => row.description),
    ).toEqual(["Codex on desktop", "Claude Code"]);
    // A session of each computer with the same number: each has its own notification.
    expect(ui.warnings.map((w) => w.message).sort()).toEqual([
      "Claude Code asks to run npm install date-fns@4 · Risk: network · Session: Add the limit",
      "Codex on desktop asks to run npm install date-fns@4 · Session: Over there",
    ]);
    // Desktop's clock is a minute ahead of this one: its request waits as long as it does.
    const row = new PendingItem(approvals.pending[0]!, l10nOf("en"), T0 + 42_000);
    expect(row.label).toBe("0:42 · npm install date-fns@4");
  });

  it("answers them over the link, from the notification too", async () => {
    const approvals = controller();
    await approvals.refresh();
    there = [from()];
    ui.answer = "Deny";
    await approvals.refresh();
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.method === "desktop:approval.decide")).toHaveLength(1),
    );
    expect(calls.find((c) => c.method === "desktop:approval.decide")?.params).toMatchObject({
      approval: "a-00000000000000d1",
      decision: "deny",
    });
    expect(calls.filter((c) => c.method === "approval.decide")).toEqual([]);
    expect(kicked).toBe(1);
  });

  it("names desktop's queue on connecting and opens its session", async () => {
    there = [from(), from({ id: "a-00000000000000d2", requested: T0 + 1 })];
    ui.answer = "Open LEMON";
    await controller().refresh();
    expect(ui.info.map((i) => i.message)).toEqual(["2 requests on desktop are waiting for you"]);
    await vi.waitFor(() =>
      expect(openWindow).toHaveBeenCalledWith({
        selection: { host: DESKTOP, session: 7 },
        focus: "approval",
      }),
    );
    ui.info = [];
    ui.answer = undefined;
    await controller("ko").refresh();
    expect(ui.info[0]?.message.replaceAll("\u2060", "")).toBe(
      "데스크톱에서 요청 2건이 기다리고 있습니다",
    );
  });

  it("marks them while the link is down, and reads them again when it is back", async () => {
    const approvals = controller();
    there = [from()];
    await approvals.refresh();
    link.state = "reconnecting";
    approvals.remoteChanged();
    await approvals.refresh(["desktop"]);
    for (const [language, words] of [
      ["en", "desktop is away · Codex on desktop"],
      ["ko", "데스크톱 연결 끊김 · 데스크톱의 Codex"],
    ] as const) {
      const row = new PendingItem(approvals.pending[0]!, l10nOf(language), T0 + 42_000);
      expect(row.description).toBe(words);
      expect(row.iconPath).toMatchObject({ id: "debug-disconnect" });
      // No inline Approve and Deny: the menu's clause is `/^lemon\.(approval|question)$/`.
      expect(row.contextValue).toBe("lemon.approval.away");
    }
    // It ended there meanwhile: the row leaves with the next look.
    link.state = "connected";
    there = [];
    approvals.remoteChanged();
    await approvals.refresh(["desktop"]);
    expect(approvals.pending).toEqual([]);
  });

  it("reads desktop again only when its link or its events changed", async () => {
    const approvals = controller();
    await approvals.refresh();
    approvals.remoteChanged();
    await approvals.refresh(["local"]);
    const reads = () => calls.filter((c) => c.method === "desktop:approval.list").length;
    const before = reads();
    approvals.remoteChanged();
    await approvals.refresh(["local"]);
    expect(reads()).toBe(before);
    lastOf.w9 = 12;
    approvals.remoteChanged();
    await approvals.refresh(["local"]);
    expect(reads()).toBe(before + 1);
  });

  it("forgets them when the desktop is unpaired", async () => {
    let paired: unknown = remote;
    there = [from()];
    const approvals = new Approvals(lemon(), () => paired as never);
    await approvals.refresh();
    expect(approvals.pending).toHaveLength(1);
    paired = null;
    approvals.remoteChanged();
    await approvals.refresh(["desktop"]);
    expect(approvals.pending).toEqual([]);
  });
});

describe("a dependency change among the risk kinds (section 16.1)", () => {
  const deps: Approval["risk"][number] = {
    id: "k2",
    kind: "dependencies",
    severity: "warn",
    text: {
      code: "risk.dependencies.two",
      args: { file: "package.json", other: "package-lock.json" },
      text: "Changes package.json and package-lock.json",
    },
    event: null,
    approval: "a-0000000000000001",
    path: null,
    command: "npm install date-fns@4",
    at: T0,
  };

  it("names it in the row, the notification and a rule, in English and Korean", () => {
    const both = approval({ risk: [...approval().risk, deps] });
    const en = l10nOf("en");
    const ko = l10nOf("ko");
    expect(itemDescription(en, pendingOf(both, en), T0 + 42_000)).toBe(
      "Claude Code · network, dependencies · waiting 0:42",
    );
    expect(itemDescription(ko, pendingOf(both, ko), T0 + 42_000)).toBe(
      "Claude Code · 네트워크, 의존성 · 0:42 대기 중",
    );
    expect(notification(en, pendingOf(both, en), "Add the monthly limit").detail).toBe(
      "Risk: network, dependencies · Session: Add the monthly limit",
    );
    expect(notification(ko, pendingOf(both, ko), "월별 한도 추가").detail).toBe(
      "위험: 네트워크, 의존성 · 세션: 월별 한도 추가",
    );
    // The row's icon is its first risk's: the globe of the network call beside it, or the file of
    // a request that only changes a manifest.
    expect(new PendingItem(pendingOf(both, en), en, T0).iconPath).toMatchObject({ id: "globe" });
    const edit = approval({
      kind: "edit",
      toolName: "Edit",
      risk: [
        {
          ...deps,
          text: {
            code: "risk.dependencies.one",
            args: { file: "Cargo.toml" },
            text: "Changes Cargo.toml",
          },
        },
      ],
    });
    expect(new PendingItem(pendingOf(edit, en), en, T0).iconPath).toMatchObject({ id: "file" });
    const made = { ...rule, toolName: "Bash", risk: ["network", "dependencies"] } as ApprovalRule;
    expect(ruleDescription(en, made)).toBe(
      "all agents · session 7 · also when: network, dependencies",
    );
    expect(ruleDescription(ko, made)).toBe(
      "모든 에이전트 · 세션 7 · 다음 경우에도: 네트워크, 의존성",
    );
  });

  it("accepts a rule made for it from a card, and still no unknown kind", () => {
    const always = parseApprovalMessage({
      type: "approve",
      host: "local",
      approval: "a-0000000000000001",
      decision: "allowAlways",
      rule: {
        match: { commandPrefix: ["npm", "install"] },
        agent: "claude-code",
        session: null,
        risk: ["network", "dependencies"],
      },
    });
    expect(always && methodOf(always).params.rule).toEqual({
      match: { commandPrefix: ["npm", "install"] },
      agent: "claude-code",
      session: null,
      risk: ["network", "dependencies"],
    });
    for (const risk of [["packages"], ["dependency"], ["network", "Dependencies"]])
      expect(
        parseApprovalMessage({
          type: "approve",
          host: "local",
          approval: "a-0000000000000001",
          decision: "allowAlways",
          rule: { match: { any: true }, agent: "*", session: null, risk },
        }),
        JSON.stringify(risk),
      ).toBeNull();
  });
});
