// What a person who uses LEMON in Korean reads of the texts that extension/src itself says
// (docs/extension.md section 6.13): the messages, input boxes and quick picks of the commands, the
// sentences of a failed connection, the refusals of pairing, and the host's own titles. The lines of
// the log stay English.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, blameRange, decision, episode, session } from "../test/fixtures";

const ui = vi.hoisted(() => ({
  said: [] as unknown[][],
  boxes: [] as Record<string, unknown>[],
  answers: [] as (string | undefined)[],
  picks: [] as { items: Record<string, unknown>[]; options: Record<string, unknown> }[],
  press: undefined as undefined | string,
  commands: [] as unknown[][],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  log: [] as string[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  const say = async (...args: unknown[]) => {
    // A Korean notification has word joiners, so that it breaks at its spaces (notify.ts).
    ui.said.push(args.map((a) => (typeof a === "string" ? a.replaceAll("\u2060", "") : a)));
    return ui.press;
  };
  return {
    ...actual,
    ViewColumn: { Active: -1, One: 1, Two: 2 },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return none;
      },
      executeCommand: async (...args: unknown[]) => void ui.commands.push(args),
    },
    window: {
      ...actual.window,
      activeTextEditor: undefined,
      tabGroups: { all: [] },
      registerWebviewPanelSerializer: () => none,
      showInformationMessage: say,
      showWarningMessage: say,
      showErrorMessage: say,
      showInputBox: async (options: Record<string, unknown>) => {
        ui.boxes.push(options);
        return ui.answers.shift();
      },
      showQuickPick: async (items: Record<string, unknown>[], options: Record<string, unknown>) =>
        void ui.picks.push({ items, options }),
      createOutputChannel: () => ({
        appendLine: (line: string) => ui.log.push(line),
        dispose() {},
        show() {},
      }),
    },
    workspace: {
      onDidChangeTextDocument: () => none,
      onDidCloseTextDocument: () => none,
      registerTextDocumentContentProvider: () => none,
      textDocuments: [],
    },
  };
});

import { Actions } from "./actions";
import { isEventRange } from "./codelens";
import { HostClient, HostError, closedError } from "./client";
import { registerCommands } from "./commands";
import { VersionContent, openDiff } from "./diff";
import { whyCard } from "./editor";
import type { Lemon } from "./extension";
import { titleWords, writerName } from "./format";
import { L10n } from "./l10n";
import { Log } from "./log";
import { inEnglish, inWords, refusalText, sayRefusalsWith } from "./refusal";
import { PAIR_REFUSALS, PairError, pairCode, type PairRunner } from "./remote/pair";
import { registerRevert } from "./revert";
import type { Actor, Coded, Episode, Session } from "./shared/journal";
import { translateCoded, type Language } from "./shared/l10n";

const dir = join(process.cwd(), "extension/l10n/src");
const read = (language: Language) =>
  Object.assign(
    {},
    ...readdirSync(dir)
      .filter((name) => name.endsWith(`.${language}.json`))
      .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8"))),
  ) as Record<string, string>;
// Read once: `L10n` asks for the bundle with every word, and there are some twenty files.
const bundles = { en: read("en"), ko: read("ko") };
const bundle = (language: Language) => bundles[language];
const l10n = (language: Language) =>
  new L10n({
    displayLanguage: () => "en",
    setting: () => language,
    bundle,
    catalog: () => ({}),
    loaded: () => undefined,
  });
const KO = l10n("ko");
const EN = l10n("en");

/** Fails for a text with an English word in it that is not a name. */
function expectKorean(text: unknown): void {
  expect(text).toMatch(/[가-힣]/);
  const rest = String(text).replace(/LEMON|Claude Code|Codex|retry limit|retry\.ts/g, "");
  expect(rest, String(text)).not.toMatch(/[A-Za-z]{2,}/);
}

let states: unknown[];
let decide: () => unknown;

function lemon(language: "en" | "ko" = "ko"): Lemon {
  const none = { dispose() {} };
  return {
    context: { subscriptions: [], extensionUri: undefined },
    log: { line: (text: string) => ui.log.push(text) },
    l10n: l10n(language),
    service: {
      status: "connected",
      journal: { call: async () => decide() },
      states: new Map(),
      stateList: () => states,
      stateByWorkspace: () => undefined,
      findEpisode: () => undefined,
      findEvent: () => undefined,
      findDecision: (id: number) => ({ state: states[0], decision: decision({ id }) }),
      togglePaused: async () => true,
      onDidChange: () => none,
      pollNow: () => undefined,
    },
  } as unknown as Lemon;
}

const actions = () => {
  const host = lemon();
  return new Actions(
    host.context,
    host.service,
    {} as never,
    new VersionContent(host),
    {} as never,
    {} as never,
    { get: async () => Promise.reject(new Error("x")) } as never,
  );
};

const state = (over: Record<string, unknown> = {}) => ({
  id: "w1",
  folder: { name: "shop", path: "/work/shop" },
  workspace: { id: "w1", root: "/work/shop" },
  sessions: new Map(),
  episodeList: () => [],
  setDecision: () => undefined,
  ...over,
});

beforeEach(() => {
  ui.said = [];
  ui.boxes = [];
  ui.answers = [];
  ui.picks = [];
  ui.press = undefined;
  ui.commands = [];
  ui.log = [];
  ui.handlers.clear();
  states = [state()];
  decide = () => ({ decision: decision() });
  sayRefusalsWith((coded) => KO.coded(coded));
});
afterEach(() => sayRefusalsWith(null));

describe("the messages of the commands", () => {
  it("says what cannot be opened or compared", async () => {
    const act = actions();
    await act.openEpisode(404);
    await act.showDiff({});
    await act.showDiff({ workspace: "w1", event: 7 });
    expect(ui.said.map(([text]) => text)).toEqual([
      "LEMON이 해당 에피소드를 찾을 수 없습니다.",
      "선택한 항목에는 비교할 변경이 없습니다.",
      "이 변경은 LEMON에 저장된 버전이 없습니다.",
    ]);
  });

  it("asks for a decision in two steps, and says what is missing", async () => {
    ui.answers = ["retry limit", "3"];
    await actions().recordDecision();
    expect(ui.boxes.map((box) => [box.title, box.prompt])).toEqual([
      ["결정 기록(1/2)", "무엇을 정했나요? 짧은 이름으로 입력하세요. 예: 재시도 횟수"],
      ["결정 기록(2/2)", '"retry limit"의 값'],
    ]);
    const [name, value] = ui.boxes.map((box) => box.validateInput as (v: string) => unknown);
    expect([name!(" "), name!("x".repeat(201)), name!("x"), value!(""), value!("3")]).toEqual([
      "이름을 입력하세요.",
      "이름이 너무 깁니다.",
      undefined,
      "값을 입력하세요.",
      undefined,
    ]);
  });

  it("changes and retires a decision", async () => {
    await actions().replaceDecision(5);
    expect(ui.boxes[0]).toMatchObject({
      title: "retry limit 변경",
      prompt: '"retry limit"의 새 값을 입력하세요. 이전 값은 기록에 남습니다.',
    });
    ui.press = "폐기";
    const asked = vi.fn(() => ({ decision: decision() }));
    decide = asked;
    await actions().retireDecision(5);
    expect(ui.said[0]).toEqual([
      '"retry limit: 3" 결정을 폐기할까요?',
      { modal: true, detail: "기록으로 옮겨지고 현재 결정에서 빠집니다." },
      "폐기",
    ]);
    // The button is compared in the language it was shown in.
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("says why a decision was not saved, and that there is no host", async () => {
    decide = () => {
      throw new HostError("stale", "That decision is no longer current.");
    };
    await actions().confirmDecision(5);
    decide = () => {
      throw closedError();
    };
    await actions().confirmDecision(5);
    states = [];
    await actions().recordDecision();
    const said = ui.said.map(([text]) => String(text));
    expect(said).toHaveLength(3);
    expect(said[1]).toBe("LEMON이 결정을 저장하지 못했습니다: 호스트와의 연결이 닫혔습니다.");
    said.forEach(expectKorean);
  });

  it("says that recording is paused, and a command that failed without a sentence", async () => {
    const host = lemon();
    registerCommands(
      { openEpisode: () => Promise.reject("x") } as never,
      host.service,
      host.log,
      host.l10n,
    );
    await ui.handlers.get("lemon.toggleRecording")!();
    await ui.handlers.get("lemon.openEpisode")!();
    expect(ui.said.map(([text]) => text)).toEqual([
      "LEMON이 기록을 일시 중지했습니다. 저장한 내용과 커밋을 기록하지 않습니다.",
      "LEMON: 명령을 실행하지 못했습니다.",
    ]);
  });

  it("names the versions of a diff", async () => {
    const content = new VersionContent(lemon());
    vi.spyOn(content, "load").mockResolvedValue({
      version: { id: 41, path: "src/retry.ts", tree: "" },
      text: "a",
      previous: "b",
    } as never);
    await openDiff(content, "w1", 41);
    const diff = ui.commands.find(([id]) => id === "vscode.diff");
    expect(diff?.[3]).toBe("retry.ts: 변경 전 ↔ 후");
  });
});

describe("the host's own titles", () => {
  const titles: [Actor, string, string][] = [
    ["person", "Your edits", "직접 수정"],
    ["person", "Your decisions", "직접 내린 결정"],
    ["git", "Commits", "커밋"],
    ["person", "Revert session: Fix the **retry** limit", "세션 되돌리기: Fix the retry limit"],
    ["person", "Revert Run #7", "격리 실행 #7 되돌리기"],
    ["person", "Revert #14", "#14 되돌리기"],
    ["person", "Revert this change", "이 변경 되돌리기"],
    ["person", "Revert 5 files from 3 episodes", "에피소드 3개의 파일 5개 되돌리기"],
    ["person", "Revert 1 file from 2 episodes", "에피소드 2개의 파일 1개 되돌리기"],
    ["person", "Revert edits in a.ts from 2 episodes", "에피소드 2개의 a.ts 수정 되돌리기"],
    // A session before its first prompt, and one known by its telemetry alone.
    ["claude-code", "Session 1a2b3c4d", "세션 1a2b3c4d"],
    ["other", "Telemetry from my-agent", "my-agent 텔레메트리"],
    ["claude-code", "Session manager", "Session manager"],
    // An agent's title is the person's prompt: its words stay.
    ["claude-code", "Your edits", "Your edits"],
    ["claude-code", "Commits of `main`", "Commits of main"],
  ];

  it("reads them in the person's language, and in English as the host wrote them", () => {
    for (const [actor, title, korean] of titles) {
      expect(titleWords(KO, { actor, title })).toBe(korean);
      expect(titleWords(EN, { actor, title })).toBe(title.replace(/[*`]/g, ""));
    }
  });

  it("says them in the words of the session window", () => {
    const web = (area: string) =>
      JSON.parse(
        readFileSync(join(process.cwd(), `extension/webview/l10n/${area}.ko.json`), "utf8"),
      ) as Record<string, string>;
    const own = bundle("ko");
    const page = { ...web("session"), ...web("revert") };
    for (const [key, there] of [
      ["title.edits", "session.title.edits"],
      ["title.decisions", "session.title.decisions"],
      ["title.session", "session.title.unnamed"],
      ["title.commits", "session.title.commits"],
      ["title.revert", "session.title.revert"],
      ["title.revertRun", "session.title.revertRun"],
      ["title.revertFiles#other", "session.title.revertFiles#other"],
      ["title.revertFiles#other", "revert.title.filesEpisodes#other"],
      ["title.revertEdits", "session.title.revertEdits"],
      ["title.revertEdits", "revert.title.editEpisodes"],
      ["title.episodes#other", "session.event.target.episodes#other"],
      ["title.episodes#other", "revert.title.episodes#other"],
      ["title.revertSession", "revert.title.session"],
      ["title.thisChange", "session.event.thisChange"],
    ] as const)
      expect([key, own[key]]).toEqual([key, page[there]]);
  });

  it("lists sessions and episodes to revert with their titles and writers", async () => {
    const mine = session({ id: 3, actor: "person", tool: "person", title: "Your edits" });
    const git = session({ id: 4, actor: "git", tool: "git", title: "Commits", updated: 1 });
    const own = [mine, git].map((s) => [s.id, s] as [number, Session]);
    states = [state({ sessions: new Map(own) })];
    registerRevert(lemon());
    await ui.handlers.get("lemon.revertSession")!();
    expect(ui.picks[0]!.items.map((item) => [item.label, item.description])).toEqual([
      ["직접 수정", "직접 · shop"],
      ["커밋", "Git · shop"],
    ]);
    states = [
      state({
        episodeList: () => [episode({ id: 9, number: 2, actor: "person", title: "Revert #1" })],
      }),
    ];
    await ui.handlers.get("lemon.revertEpisode")!();
    expect(ui.picks[1]!.items.map((item) => [item.label, item.description])).toEqual([
      ["#2 #1 되돌리기", "직접 · shop"],
    ]);
  });

  it("lists them with the numbers of episodes, never with the ID of an episode or a session", async () => {
    const codex = { actor: "codex", tool: "codex" } as const;
    const rows = [
      session({ ...codex, id: 3, title: "Fix dates", episodes: [40, 47], number: 14, updated: 3 }),
      session({ ...codex, id: 4, title: "", episodes: [48], number: 15, updated: 2 }),
      session({ ...codex, id: 5, title: "", episodes: [], number: null, updated: 1 }),
    ];
    // 48 is older than what the window holds.
    const held = [episode({ id: 40, number: 12 }), episode({ id: 47, number: 14 })];
    states = [
      state({
        sessions: new Map(rows.map((s) => [s.id, s] as [number, Session])),
        episodes: new Map(held.map((e) => [e.id, e] as [number, Episode])),
      }),
    ];
    registerRevert(lemon());
    const first = ui.picks.length;
    await ui.handlers.get("lemon.revertSession")!();
    await ui.handlers.get("lemon.revertEpisode")!();
    const labels = ui.picks.slice(first).map((pick) => pick.items.map((item) => item.label));
    expect(labels).toEqual([
      ["Fix dates", "Codex #15", "Codex"],
      ["#14 Fix dates", "#12 Fix dates", "Codex"],
    ]);
  });

  it("names a tool LEMON does not know by its own label", () => {
    expect(writerName(KO, { actor: "other", tool: "aider" })).toBe("aider");
    expect(writerName(KO, { actor: "codex", tool: "codex" })).toBe("Codex");
  });

  it("says them on the hover card of a line", () => {
    const range = blameRange({ actor: "person" });
    if (!isEventRange(range)) throw new Error("not an event range");
    const card = whyCard({
      range,
      start: range.start,
      end: range.end,
      l: KO,
      uriPath: "src/retry.ts",
      workspace: "w1",
      detail: undefined,
      episode: episode({ number: 2, title: "Your edits", actor: "person" }),
      assumptions: [],
      now: NOW,
    }).value;
    expect(card).toContain("#2 직접 수정");
    expect(card).not.toContain("Your edits");
  });
});

describe("the wording of the catalogs", () => {
  const folder = (at: string, language: Language) =>
    readdirSync(join(process.cwd(), at))
      .filter((name) => name.endsWith(`.${language}.json`))
      .map((name) => JSON.parse(readFileSync(join(process.cwd(), at, name), "utf8")) as object);
  const web = (language: Language) =>
    Object.assign({}, ...folder("extension/webview/l10n", language)) as Record<string, string>;

  const nls = JSON.parse(
    readFileSync(join(process.cwd(), "extension/package.nls.ko.json"), "utf8"),
  ) as Record<string, string>;
  const korean = () =>
    [bundle("ko"), web("ko"), nls].flatMap((messages) => Object.entries(messages));

  it("never calls the person 나, 내, 내가 or 사용자", () => {
    const found = korean().filter(([, text]) =>
      /(?<![가-힣])(?:내|내가|나|나의|제가|사용자)(?=[\s,.]|[은는이가의를]\s|$)/.test(text),
    );
    expect(found).toEqual([]);
  });

  it("calls an agent's edit 수정, and keeps 편집 for the editor and for a rule the person edits", () => {
    const rules = /^(?:command\.editRule|approval\.(?:menu\.editRule|rules\.edit(?:ing|Of)?))$/;
    const found = korean().filter(([key, text]) => /편집(?!기)/.test(text) && !rules.test(key));
    expect(found).toEqual([]);
    const said = { ...web("ko"), ...bundle("ko") };
    for (const key of ["editor.lens.editing", "now.edit"]) expect(said[key]).toBe("{path} 수정 중");
    for (const key of ["session.step.editing", "session.editLegend", "map.legend.editingShort"])
      expect(said[key]).toBe("수정 중");
  });

  it("says import, the status bar and the stages of a Run as the other views do", () => {
    const said = { ...web("ko"), ...bundle("ko") };
    const imports = Object.entries(web("ko")).filter(([key]) => /^(?:flow\.)?impact\./.test(key));
    expect(imports.filter(([, text]) => /가져오|가져옴/.test(text))).toEqual([]);
    expect(said["flow.impact.how.imports"]).toBe("import: {path}");
    const bar = Object.entries(bundle("ko")).filter(([key]) => key.startsWith("statusbar."));
    expect(bar.filter(([, text]) => text.includes("클릭하여"))).toEqual([]);
    expect(said["risk.status.hour#other"]).toContain("진행 중인 세션");
    expect(said["run.stage.recheck"]).toBe(said["revert.stage.recheckPending"]);
    expect(said["run.stage.apply"]).toBe(said["revert.stage.applyOnce"]);
    const outside = "LEMON이 변경은 감지했지만 누가 했는지는 모릅니다.";
    expect(said["changes.confidence.outside"]).toContain(outside);
    expect(said["confidence.unattributed.outside"]).toContain(outside);
  });

  it("names a line by its number in one way, and a range of lines does not read as a count", () => {
    const lines = korean().filter(([, text]) => /번째 줄|\}[~–-]\{\w+\}줄/.test(text));
    expect(lines).toEqual([]);
    const said = web("ko");
    expect(said["session.lines"]).toBe("{path} · {start}–{end}번 줄");
    expect(bundle("ko")["editor.why.lines"]).toBe(said["revert.diff.hunkLines"]);
    expect(bundle("ko")["editor.why.line"]).toBe(said["revert.diff.hunkLine"]);
  });

  it("says that events are left on desktop, not that they wait more", () => {
    expect(web("ko")["remote.events.waiting#other"]).toBe(
      "{count}개 받음, 데스크톱에 남은 이벤트 있음",
    );
  });

  it("names one thing with one word", () => {
    const wrong = {
      거절: "거부",
      "작업 공간": "작업 영역",
      "이 지도": "이 맵",
      새로고침: "새로 고침",
      미리보기: "미리 보기",
      글롭: "glob",
      "출처 미상": "출처 불명",
    };
    const found = korean().filter(([, text]) => Object.keys(wrong).some((w) => text.includes(w)));
    expect(found).toEqual([]);
    const said = web("ko");
    const own = bundle("ko");
    const confirm = ["map.panel.confirm", "impact.side.confirm", "session.confirm"];
    expect(confirm.map((key) => said[key])).toEqual(["확정", "확정", "확정"]);
    expect([own["editor.why.confirm"], nls["command.confirmDecision"]]).toEqual(["확정", "확정"]);
    const kinds = ["steps.kind", "changes.stepKind", "impact.stepKind"];
    for (const kind of ["plan", "cause", "decision", "verify", "next", "fixed", "blocked", "done"])
      expect(new Set(kinds.map((area) => said[`${area}.${kind}`])).size, kind).toBe(1);
  });

  it("says a confidence in the hover card and in Changes with the same sentence", () => {
    const [ownEn, saidEn, own, said] = [bundle("en"), web("en"), bundle("ko"), web("ko")];
    const same = Object.keys(ownEn).filter(
      (key) => key.startsWith("confidence.") && saidEn[key] === ownEn[key],
    );
    expect(same.length).toBeGreaterThan(3);
    for (const key of same) expect([key, own[key]]).toEqual([key, said[key]]);
  });

  it("says after a loss with no event only that nothing happened: there is nothing that could be lost", () => {
    expect(web("en")["remote.marker.back#=0"]).toBe(
      "Back at {time} after {away} away. Nothing happened on desktop meanwhile.",
    );
    expect(web("ko")["remote.marker.back#=0"]).toBe(
      "{away} 동안 끊겼다가 {time}에 다시 연결되었습니다. 그동안 데스크톱에서 일어난 일은 없습니다.",
    );
  });
});

describe("the sentence of an error", () => {
  const failed = async (client: HostClient) =>
    client.call("journal.since", {}).then(
      () => "answered",
      (error: Error) => error.message,
    );

  it("says why the host was not reached", async () => {
    const client = new HostClient({
      binary: "/b/lemon-host",
      root: "/r",
      spawn: () => {
        throw new Error("spawn ENOENT");
      },
    });
    expect(await failed(client)).toBe(
      "LEMON 호스트 프로그램을 시작하지 못했습니다: Error: spawn ENOENT",
    );
    await client.close();
    expect(await failed(client)).toBe("호스트와의 연결이 닫혔습니다.");
  });

  it("has an entry in both languages for each code, with the English sentence of the code", () => {
    const sources = ["client.ts", "service.ts", "window/reach.ts", "remote/link.ts", "editor.ts"];
    const en = bundle("en");
    let found = 0;
    for (const name of sources) {
      const text = readFileSync(join(process.cwd(), "extension/src", name), "utf8");
      for (const [, code, said] of text.matchAll(/inWords\(\s*"([^"]+)",\s*"([^"]+)"/g)) {
        found++;
        const webview = JSON.parse(
          readFileSync(join(process.cwd(), "extension/webview/l10n/map.en.json"), "utf8"),
        ) as Record<string, string>;
        expect([code, en[code!] ?? webview[code!]]).toEqual([code, said]);
      }
    }
    expect(found).toBeGreaterThan(15);
  });

  it("says each refusal of `lemon-host pair`, and knows every one the host has", async () => {
    const host = readFileSync(join(process.cwd(), "host/src/pair.rs"), "utf8");
    const display = host.slice(host.indexOf("impl fmt::Display for PairError"));
    const sentences = [...display.slice(0, display.indexOf("\n}\n")).matchAll(/"([^"]+)"/g)];
    expect([...PAIR_REFUSALS.keys()].sort()).toEqual(sentences.map(([, text]) => text).sort());
    const en = bundle("en");
    for (const [sentence, code] of PAIR_REFUSALS) {
      expect(en[code]).toBe(sentence);
      const run: PairRunner = async () => ({
        code: 1,
        stdout: JSON.stringify({ error: sentence }),
        stderr: "",
      });
      const error = await pairCode(run, "/r", "10.0.0.1").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PairError);
      expect((error as Error).message).toBe(KO.t(code));
      expect((error as Error).message).not.toBe(sentence);
    }
  });

  it("says a refusal of the host by its code, alone and in a sentence around it", async () => {
    const refused = { code: "journal.refused.notAssumption", args: {} };
    const text = "Only an assumption can be confirmed.";
    decide = () => {
      throw new HostError("invalid", refusalText({ coded: refused }, text), true, refused.code);
    };
    await actions().confirmDecision(5);
    expect(ui.said[0]![0]).toBe("LEMON이 결정을 저장하지 못했습니다: 가정만 확정할 수 있습니다.");
    // Why an agent of a Run did not start, on the page of the Run: LEMON's reason in the language
    // of the sentence, and the system's as it was said, in quotation marks.
    const run = JSON.parse(
      readFileSync(join(process.cwd(), "extension/webview/l10n/run.ko.json"), "utf8"),
    ) as Record<string, string>;
    const failure = (reason: string | Coded): Coded => ({
      code: "run.attempt.startFailed",
      args: { tool: "Codex", reason },
      text: "Codex could not start: …",
    });
    const ours: Coded = {
      code: "session.refused.notInstalled",
      args: { tool: "Codex" },
      text: "Codex is not installed on this computer, or not in PATH.",
    };
    const page = { ...KO.catalog(), ...run };
    expect(translateCoded(page, failure(ours), "ko")).toBe(
      "Codex를 시작하지 못했습니다: Codex가 이 컴퓨터에 설치되어 있지 않거나 PATH에 없습니다.",
    );
    expect(translateCoded(page, failure("“No such device.”"), "ko")).toBe(
      "Codex를 시작하지 못했습니다: “No such device.”",
    );
  });

  it("is English in the log", () => {
    const said = closedError().message;
    expect(said).toBe("호스트와의 연결이 닫혔습니다.");
    const log = new Log();
    log.line(`Host status: unreachable (${said})`);
    expect(ui.log[0]).toMatch(
      /^\[\d\d:\d\d:\d\d\] Host status: unreachable \(The connection to the host is closed\.\)$/,
    );
    // The arguments are those of that error; what no code said stays.
    const other = inWords("host.error.exit", "The connection to the host closed (exit 5).", {
      code: "5",
    });
    expect(inEnglish(`a: ${other} b`)).toBe("a: The connection to the host closed (exit 5). b");
    expect(inEnglish("외부 오류")).toBe("외부 오류");
    expect(refusalText({}, "Not coded.")).toBe("Not coded.");
  });
});
