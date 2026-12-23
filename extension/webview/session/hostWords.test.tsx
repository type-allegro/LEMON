// @vitest-environment jsdom
// The host's own sentences that carry no code (docs/extension.md section 6.4): what a real host
// stored of a Claude Code session with a read, two searches, a tool, a subagent, an assumption, a
// commit and a revert. The window writes each in the person's language, from the event's detail; a
// sentence that an agent, a person or another tool wrote stays as it is.
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Coded, Episode, EventDetail, JournalEvent } from "../../src/shared/journal";
import type { SessionWindowState } from "../../src/shared/messages";
import { setCatalog } from "../l10n";
import { windowFixture } from "./fixture";
import { eventSummary, sessionTitle } from "./presentation";
import { mountSession } from "./testHarness";

const merge = (files: Record<string, Record<string, string>>) =>
  Object.assign({}, ...Object.values(files));
const english = merge(
  import.meta.glob<Record<string, string>>("../l10n/*.en.json", { eager: true, import: "default" }),
);
const korean = merge(
  import.meta.glob<Record<string, string>>("../l10n/*.ko.json", { eager: true, import: "default" }),
);
const inKorean = () => setCatalog("ko", { ...english, ...korean }, {});
beforeEach(() => setCatalog("en", english, {}));
afterEach(() => setCatalog("en", english, {}));

const event = (
  detail: Record<string, unknown>,
  summary: string,
  over: Partial<JournalEvent> = {},
): JournalEvent => ({
  ...windowFixture().selected!.events[0]!,
  summary,
  summaryCode: null,
  kind: detail.kind as JournalEvent["kind"],
  detail: detail as EventDetail,
  ...over,
});
const revert = (kind: string, target: string, over: Record<string, unknown> = {}) =>
  event(
    { kind: "revert", revert: "r1", target: { kind }, files: ["a.ts"], ...over },
    `Reverted ${target} (1 file)`,
    {
      actor: "person",
      summaryCode: {
        code: "revert.summary",
        args: { target, files: 1, count: 1 },
        text: `Reverted ${target} (1 file)`,
      } as Coded,
    },
  );

const HOST: [JournalEvent, string, string][] = [
  [event({ kind: "session", phase: "start" }, "Session started"), "Session started", "세션 시작"],
  [
    event({ kind: "session", phase: "stop" }, "Session stopping"),
    "Session stopping",
    "세션 중지 중",
  ],
  [event({ kind: "session", phase: "end" }, "Session ended"), "Session ended", "세션 종료"],
  [event({ kind: "session", phase: "stop" }, "Agent stopped"), "Agent stopped", "에이전트 멈춤"],
  [
    event(
      { kind: "session", phase: "stop", reason: "API Error: 529" },
      "Agent stopped: API Error: 529",
    ),
    "Agent stopped: API Error: 529",
    "에이전트 멈춤: API Error: 529",
  ],
  [
    event({ kind: "model", to: "claude-sonnet-5" }, "Model: claude-sonnet-5"),
    "Model: claude-sonnet-5",
    "모델: claude-sonnet-5",
  ],
  [
    event({ kind: "read", paths: ["src/a.txt"] }, "Read src/a.txt"),
    "Read src/a.txt",
    "src/a.txt 읽음",
  ],
  [
    event({ kind: "read", paths: ["a.ts", "b.ts"] }, "Read 2 files"),
    "Read 2 files",
    "파일 2개 읽음",
  ],
  [
    event({ kind: "read", paths: [] }, "Searched files for **/*.txt"),
    "Searched files for **/*.txt",
    "**/*.txt 파일 찾기",
  ],
  [
    event({ kind: "read", paths: ["src"] }, "Searched for in x in src"),
    "Searched for in x in src",
    "src에서 in x 검색",
  ],
  [
    event({ kind: "read", paths: ["."] }, "Searched for alpha in the project"),
    "Searched for alpha in the project",
    "프로젝트에서 alpha 검색",
  ],
  [event({ kind: "read", paths: [], tool: "Grep" }, "Used Grep"), "Used Grep", "Grep 사용"],
  [event({ kind: "tool", name: "WebFetch" }, "Used WebFetch"), "Used WebFetch", "WebFetch 사용"],
  [
    event({ kind: "tool", name: "clocksleep" }, "Waited 1.5 s", {
      summaryCode: {
        code: "summary.tool.waited",
        args: { seconds: 1.5 },
        text: "Waited 1.5 s",
      },
    }),
    "Waited 1.5 s",
    "1.5초 기다림",
  ],
  [
    event({ kind: "tool", name: "WebFetch", failed: true }, "WebFetch failed: timed out"),
    "WebFetch failed: timed out",
    "WebFetch 실패: timed out",
  ],
  [
    event(
      { kind: "subagent", phase: "start", description: "Look around" },
      "Started a subagent: Look around",
    ),
    "Started a subagent: Look around",
    "하위 에이전트 시작: Look around",
  ],
  [
    event(
      { kind: "subagent", phase: "end", description: "Look around" },
      "Finished a subagent: Look around",
    ),
    "Finished a subagent: Look around",
    "하위 에이전트 완료: Look around",
  ],
  [
    event({ kind: "decision", action: "created" }, "Assumed: Pay day"),
    "Assumed: Pay day",
    "가정: Pay day",
  ],
  [
    event({ kind: "decision", action: "created" }, "Decided: Pay day"),
    "Decided: Pay day",
    "결정: Pay day",
  ],
  [
    event({ kind: "decision", action: "confirmed" }, "Confirmed: Pay day"),
    "Confirmed: Pay day",
    "확정됨: Pay day",
  ],
  [
    event({ kind: "decision", action: "replaced" }, "Replaced: Pay day"),
    "Replaced: Pay day",
    "대체됨: Pay day",
  ],
  [
    event({ kind: "decision", action: "retired" }, "Retired: Pay day"),
    "Retired: Pay day",
    "폐기됨: Pay day",
  ],
  [
    event(
      { kind: "commit", sha: "0123456789abcdef", subject: "Change a" },
      "Committed 0123456: Change a",
    ),
    "Committed 0123456: Change a",
    "커밋 0123456: Change a",
  ],
  [
    event(
      { kind: "commit", sha: "0123456789abcdef", subject: "Change a", during: "echo ran: 1" },
      "Commit 0123456 while echo ran: 1 ran: Change a",
    ),
    "Commit 0123456 while echo ran: 1 ran: Change a",
    "echo ran: 1 실행 중의 커밋 0123456: Change a",
  ],
  [
    event({ kind: "telemetry", name: "hook_registered" }, "Telemetry: hook_registered"),
    "Telemetry: hook_registered",
    "텔레메트리: hook_registered",
  ],
  // The revert's own edits are no saves in VS Code.
  [
    event(
      { kind: "edit", path: "src/a.txt", added: 2, removed: 1, via: 9 },
      "Reverted src/a.txt (+2 -1)",
      { actor: "person" },
    ),
    "Reverted src/a.txt (+2 −1)",
    "src/a.txt 되돌림 (+2 −1)",
  ],
  [revert("session", "session Go"), "Reverted session Go: 1 file", "Go 세션 되돌림: 파일 1개"],
  [
    revert("episode", "episode #14"),
    "Reverted episode #14: 1 file",
    "에피소드 #14 되돌림: 파일 1개",
  ],
  [revert("run", "Run #7"), "Reverted Run #7: 1 file", "격리 실행 #7 되돌림: 파일 1개"],
  [
    revert("files", "5 files from 3 episodes"),
    "Reverted 5 files from 3 episodes: 1 file",
    "에피소드 3개의 파일 5개 되돌림: 파일 1개",
  ],
  [
    revert("hunks", "edits in a.ts from 2 episodes"),
    "Reverted edits in a.ts from 2 episodes: 1 file",
    "에피소드 2개의 a.ts 수정 되돌림: 파일 1개",
  ],
  [
    revert("files", "2 files from #14"),
    "Reverted 2 files from #14: 1 file",
    "#14의 파일 2개 되돌림: 파일 1개",
  ],
  [
    revert("file", "a.ts from this change"),
    "Reverted a.ts from this change: 1 file",
    "이 변경의 a.ts 되돌림: 파일 1개",
  ],
  [
    revert("edit", "edit in a.ts (#14)"),
    "Reverted edit in a.ts (#14): 1 file",
    "#14의 a.ts 수정 되돌림: 파일 1개",
  ],
];

describe("a sentence of the host without a code is said in the person's language", () => {
  it.each(HOST)("%#", (given, en, ko) => {
    expect(eventSummary(given)).toBe(en);
    inKorean();
    expect(eventSummary(given)).toBe(ko);
  });

  it("and one that somebody else wrote stays as it is", () => {
    inKorean();
    for (const [detail, summary] of [
      // `journal.ingest` takes a sentence of the tool that sends the event (section 21.1).
      [{ kind: "tool", name: "deploy" }, "Deployed to staging"],
      [{ kind: "session", phase: "start" }, "Nightly run began"],
      [{ kind: "read", paths: ["a.ts"] }, "Opened a.ts"],
    ] as const)
      expect(eventSummary(event(detail, summary))).toBe(summary);
    const said = { code: "summary.command.none", args: {}, text: "x" } as unknown as Coded;
    expect(
      eventSummary(event({ kind: "tool", name: "x" }, "Used x", { summaryCode: said })),
    ).not.toBe("x 사용");
  });
});

describe("a check whose result nobody told", () => {
  const ran = (exitCode: number | null, count: number, end: string) =>
    event(
      { kind: "command", command: "npm test", exitCode, failed: false, check: true, output: "" },
      `Ran npm test ${end}`,
      {
        summaryCode: {
          code: "summary.command.ran",
          args: { command: "npm test", count },
          text: `Ran npm test ${end}`,
        },
      },
    );

  it("says so in its row, in both languages, and never that it passed", () => {
    const untold = ran(null, 4, "(result not told)");
    expect(eventSummary(untold)).toBe("Ran npm test (result not told)");
    inKorean();
    expect(eventSummary(untold)).toBe("npm test 실행 (결과 알 수 없음)");
    // One with an exit code writes it under its sentence, as before.
    expect(eventSummary(ran(0, 1, "(passed)"))).toBe("npm test 실행");
  });
});

describe("the titles the host gives a person's and Git's sessions", () => {
  it("are said in the person's language, and an agent's session keeps the words of its prompt", () => {
    inKorean();
    const title = (actor: string, text: string) =>
      sessionTitle({ actor: actor as Episode["actor"], title: text });
    expect(title("person", "Your edits")).toBe("직접 수정");
    expect(title("git", "Commits")).toBe("커밋");
    expect(title("claude-code", "Your edits")).toBe("Your edits");
    expect(title("claude-code", "Commits")).toBe("Commits");
    // A session before its first prompt has a title of the host's.
    expect(title("claude-code", "Session 1a2b3c4d")).toBe("세션 1a2b3c4d");
    expect(title("claude-code", "Session manager")).toBe("Session manager");
    // So has one known by its telemetry alone.
    expect(title("other", "Telemetry from my-agent")).toBe("my-agent 텔레메트리");
    expect(title("other", "Telemetry from the sensors")).toBe("Telemetry from the sensors");
  });

  it.each([
    ["Your edits", "직접 수정"],
    ["Your decisions", "직접 내린 결정"],
    ["Revert session: **Raise** the limit", "세션 되돌리기: Raise the limit"],
    ["Revert #14", "#14 되돌리기"],
    ["Revert Run #7", "격리 실행 #7 되돌리기"],
    ["Revert this change", "이 변경 되돌리기"],
  ])("the heading of %s", (title, said) => {
    const state: SessionWindowState = structuredClone(windowFixture());
    const selected = state.selected!;
    selected.session = { ...selected.session, actor: "person", title: "Your edits" };
    selected.episodes = [
      { ...selected.episodes[0]!, actor: "person", title, instruction: null, via: null },
    ];
    selected.events = [
      event({ kind: "edit", path: "a.ts", added: 1, removed: 0 }, "Saved a.ts (+1 -0)", {
        actor: "person",
        episode: selected.episodes[0]!.id,
      }),
    ];
    Object.assign(selected, { steps: [], approvals: [], risk: [], editingNow: null });
    const view = mountSession(state);
    view.language("ko");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("직접 수정");
    expect(document.querySelector(".session-episode > summary")!.textContent).toMatch(
      new RegExp(`^${said.replace(/[#]/g, "\\$&")} · `),
    );
  });
});
