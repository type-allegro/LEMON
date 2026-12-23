// @vitest-environment jsdom
// The session header's control, notes and notices (docs/extension.md sections 6.4, 7.2, 7.3, 11.6
// and 19.4), in English and Korean.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Session } from "../../src/shared/journal";
import type { Process } from "../../src/shared/session";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const process: Process = {
  mode: "direct",
  cwd: "/work/expense-cli",
  state: "running",
  turn: "1",
  pid: 4242,
  paused: false,
  tools: { edit: "allow", bash: "ask", web: "ask" },
  model: "claude-sonnet-5",
  started: 0,
  ended: null,
  exit: null,
  error: null,
};

/** The live window with its selected session changed. */
function withSession(change: Partial<Session>) {
  const state = windowFixture();
  const selected = state.selected!;
  selected.session = { ...selected.session, ...change };
  return state;
}

const meta = (container: HTMLElement) =>
  container.querySelector(".session-live-header .session-meta")?.textContent ?? "";
const note = (container: HTMLElement, name: string) =>
  container.querySelector(`.session-live-header [data-note="${name}"]`);

describe("section 11.6: the header names how LEMON controls the session", () => {
  it("reads Driven by LEMON and the folder for a driven session, in English and Korean", () => {
    const view = mountSession(withSession({ control: "driven" }));
    expect(meta(view.container)).toBe(
      "Claude Code · claude-sonnet-5 · main · Driven by LEMON · Direct in this folder · Local · 6m 12s",
    );
    expect(note(view.container, "observed")).toBeNull();
    view.language("ko");
    expect(meta(view.container)).toContain("LEMON이 실행 · 이 폴더에 직접");
  });

  it("names the Run of an isolated driven session", () => {
    const view = mountSession(withSession({ control: "driven", run: "7" }));
    expect(meta(view.container)).toContain("Driven by LEMON · Isolated Run #7");
    view.language("ko");
    expect(meta(view.container)).toContain("LEMON이 실행 · 격리 실행 #7");
  });

  it("reads Attached for an attached Codex session, without a folder of LEMON's", () => {
    const view = mountSession(
      withSession({ actor: "codex", tool: "codex", model: "gpt-5.5-codex", control: "attached" }),
    );
    expect(meta(view.container)).toBe("Codex · gpt-5.5-codex · main · Attached · Local · 6m 12s");
    expect(note(view.container, "observed")).toBeNull();
    view.language("ko");
    expect(meta(view.container)).toContain(" · 연결됨 · ");
    expect(meta(view.container)).not.toContain("직접 실행");
  });

  it("reads Observed and says how to control an observed Codex session", () => {
    const view = mountSession(
      withSession({ actor: "codex", tool: "codex", model: "gpt-5.5-codex", control: "observed" }),
    );
    expect(meta(view.container)).toBe("Codex · gpt-5.5-codex · main · Observed · Local · 6m 12s");
    expect(note(view.container, "observed")?.textContent).toBe(
      "Observed: LEMON reads this session's transcript and hooks. Start Codex without --no-daemon to control it from LEMON.",
    );
    view.language("ko");
    expect(meta(view.container)).toContain(" · 관찰 중 · ");
    expect(note(view.container, "observed")?.textContent).toBe(
      "관찰 중: LEMON은 이 세션의 기록과 훅을 읽습니다. LEMON에서 제어하려면 --no-daemon 없이 Codex를 시작하세요.",
    );
  });

  it("gives an observed Claude Code session the label without the Codex sentence", () => {
    const view = mountSession(withSession({ control: "observed" }));
    expect(meta(view.container)).toContain(" · Observed · ");
    expect(note(view.container, "observed")).toBeNull();
  });

  it("shows no control and no folder for a person session", () => {
    const view = mountSession(
      withSession({ actor: "person", tool: "person", model: null, control: null }),
    );
    expect(meta(view.container)).toBe("You · main · Local · 6m 12s");
  });
});

describe("sections 7.2 and 7.3: LEMON tools are not available in this session", () => {
  const notice = {
    code: "session.lemonToolsUnavailable",
    args: {},
    text: "LEMON tools are not available in this session",
  };

  it("shows the process notice as a note, never as the process error, in English and Korean", () => {
    const view = mountSession(withSession({ process: { ...process, notice } }));
    expect(note(view.container, "notice")?.textContent).toBe(
      "LEMON tools are not available in this session",
    );
    expect(view.container.querySelector(".session-live-header .session-danger")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    view.language("ko");
    expect(note(view.container, "notice")?.textContent).toBe(
      "이 세션에서는 LEMON 도구를 사용할 수 없습니다",
    );
  });

  it("is gone once the host clears the notice", () => {
    const view = mountSession(withSession({ process: { ...process, notice } }));
    view.update(withSession({ process: { ...process, notice: null } }));
    expect(note(view.container, "notice")).toBeNull();
    view.update(withSession({ process }));
    expect(note(view.container, "notice")).toBeNull();
    expect(screen.queryByText("LEMON tools are not available in this session")).toBeNull();
  });
});

describe("section 19.4: the hooks-missing notice is in the header of that Codex session only", () => {
  const codex = { actor: "codex", tool: "codex", control: "observed" } as const;

  it("shows it with Copy /hooks for a Codex session LEMON does not drive, in English and Korean", () => {
    const view = mountSession(withSession({ ...codex, hooksMissing: true }));
    expect(note(view.container, "hooksMissing")?.textContent).toBe(
      "LEMON's hooks have not run in this Codex session. Type /hooks in Codex and trust them.Copy /hooks",
    );
    // The window's banner row does not carry it: that holds the notices of no one session, to trust
    // the hooks in Codex and to reload Cursor (sessionBanners).
    expect(view.container.querySelector(".session-banner")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy /hooks" }));
    expect(view.posted).toContainEqual({ type: "command", command: "lemon.copyHooksCommand" });
    view.language("ko");
    expect(note(view.container, "hooksMissing")?.textContent).toBe(
      "이 Codex 세션에서 LEMON 훅이 실행되지 않았습니다. Codex에서 /hooks를 입력하고 훅을 신뢰하세요./hooks 복사",
    );
  });

  it("gives one instruction at a time: the window's trust banner waits while the header says it", () => {
    const banner = {
      id: "codexTrust",
      text: { code: "codexTrust.banner", args: {}, text: "Start a new Codex session" },
      actions: [
        {
          label: { code: "codexTrust.done", args: {}, text: "Done" },
          command: "lemon.codexTrustDone",
        },
      ],
    };
    const other = { ...banner, id: "cursorReload" };
    const at = (over: Parameters<typeof withSession>[0]) => ({
      ...withSession(over),
      banners: [banner, other],
    });
    const view = mountSession(at({ ...codex, hooksMissing: true }));
    const shown = () => view.container.querySelectorAll(".session-banner").length;
    expect(note(view.container, "hooksMissing")).not.toBeNull();
    // Another notice is no instruction about that trust and stays.
    expect(shown()).toBe(1);
    // A session whose header does not say it leaves the banner, and so does the start page.
    view.update(at({ ...codex, hooksMissing: false }));
    expect(shown()).toBe(2);
    view.update(at({ ...codex, control: "driven", hooksMissing: true }));
    expect(shown()).toBe(2);
    view.update({ ...windowFixture("empty"), banners: [banner, other] });
    expect(shown()).toBe(2);
  });

  it("shows it for an attached Codex session too, and never for a driven one or another session", () => {
    const attached = mountSession(
      withSession({ ...codex, control: "attached", hooksMissing: true }),
    );
    expect(note(attached.container, "hooksMissing")).not.toBeNull();
    attached.unmount();
    const driven = mountSession(withSession({ ...codex, control: "driven", hooksMissing: true }));
    expect(note(driven.container, "hooksMissing")).toBeNull();
    driven.unmount();
    const flagless = mountSession(withSession({ ...codex, hooksMissing: false }));
    expect(note(flagless.container, "hooksMissing")).toBeNull();
    flagless.unmount();
    const claude = mountSession(withSession({ control: "observed", hooksMissing: true }));
    expect(note(claude.container, "hooksMissing")).toBeNull();
  });
});

describe("section 11.1: what LEMON could not read of a session is a note in its header", () => {
  const link = {
    code: "session.unread.daemonGone",
    args: {},
    text: "LEMON lost the connection to the Codex daemon. It can no longer answer or message this session.",
  };

  it("counts the lines and names the lost connection in one note, in English and Korean", () => {
    const view = mountSession(withSession({ unread: { long: 2 } }));
    expect(note(view.container, "unread")?.textContent).toBe(
      "2 lines of this transcript were too long to read.",
    );
    view.language("ko");
    expect(note(view.container, "unread")?.textContent).toBe(
      "이 세션 기록에서 2줄은 너무 길어 읽지 못했습니다.",
    );
    view.unmount();
    const all = mountSession(withSession({ unread: { long: 1, unknown: 3, link } }));
    expect(note(all.container, "unread")?.textContent).toBe(
      `${link.text} 1 line of this transcript was too long to read. LEMON could not understand 3 lines of this transcript.`,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    all.language("ko");
    expect(note(all.container, "unread")?.textContent).toMatch(
      /^Codex 데몬과의 연결이 끊겼습니다\./,
    );
  });

  it("shows nothing when nothing is missing", () => {
    const view = mountSession(withSession({}));
    expect(note(view.container, "unread")).toBeNull();
    view.update(withSession({ unread: {} }));
    expect(note(view.container, "unread")).toBeNull();
  });
});
