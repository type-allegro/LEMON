// @vitest-environment jsdom
// A session LEMON does not drive and no hook of which has run (docs/extension.md sections 4.13 and
// 6.5): the host refuses Pause, Stop and a message, so the window has them off and says why.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Session } from "../../src/shared/journal";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

const PLAIN = "LEMON's hooks have not run in this session.";
const UNTRUSTED =
  "LEMON's hooks have not run in this Codex session. Type /hooks in Codex and trust them.";
const codex = { actor: "codex", tool: "codex", control: "observed" } as const;
const keys = { pause: "Alt+P", stop: "Alt+X", send: "Ctrl+Enter" };

/** The live window, nothing waiting in it, with its selected session changed. */
function withSession(change: Partial<Session>) {
  const state = windowFixture();
  const selected = state.selected!;
  selected.approvals = [];
  selected.questions = [];
  selected.session = { ...selected.session, control: "observed", ...change };
  return state;
}

const button = (name: RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const field = () => document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
const under = () => document.querySelector(".session-composer-off")?.textContent;
const note = (name: string) =>
  document.querySelector(`.session-live-header [data-note="${name}"]`)?.textContent;
const hints = () => document.querySelector(".session-keys")?.textContent ?? "";

describe("a session no hook of LEMON has run in", () => {
  it("has Pause and Stop off with the reason, for each tool, and their keys do nothing", () => {
    for (const tool of ["claude-code", "codex", "cursor"] as const) {
      const view = mountSession(withSession({ actor: tool, tool, hooked: false }), { keys });
      for (const name of [/^Pause/, /^Stop/]) {
        expect(button(name).disabled, tool).toBe(true);
        expect(button(name).title, tool).toBe(PLAIN);
      }
      expect(note("noHooks"), tool).toBe(PLAIN);
      expect(hints(), tool).not.toMatch(/Pause|Stop/);
      view.key("pause");
      view.key("stop");
      expect(view.posted.filter(({ type }) => /pause|stop|interrupt/.test(type))).toEqual([]);
      view.unmount();
    }
  });

  it("says once what to do when the hooks wait for trust in Codex, in English and Korean", () => {
    const view = mountSession(withSession({ ...codex, hooked: false, hooksMissing: true }));
    expect(note("hooksMissing")).toContain(UNTRUSTED);
    expect(note("noHooks")).toBeUndefined();
    expect(button(/^Pause/).title).toBe(UNTRUSTED);
    expect(under()).toBe(UNTRUSTED);
    view.language("ko");
    const korean =
      "이 Codex 세션에서 LEMON 훅이 실행되지 않았습니다. Codex에서 /hooks를 입력하고 훅을 신뢰하세요.";
    expect(button(/^일시 중지/).title).toBe(korean);
    expect(under()).toBe(korean);
    expect(field().placeholder).toBe("Codex에 메시지 보내기");
  });

  it("takes no message for Codex: the field is off, keeps its text and says why", () => {
    const view = mountSession(withSession({ ...codex, hooked: true }), { keys });
    fireEvent.change(field(), { target: { value: "Also update the docs." } });
    expect(button(/^Send/).disabled).toBe(false);
    view.update(withSession({ ...codex, hooked: false }));
    expect(field().readOnly).toBe(true);
    expect(field().value).toBe("Also update the docs.");
    expect(field().placeholder).toBe("Message Codex");
    expect(button(/^Send/).disabled).toBe(true);
    expect(under()).toBe(PLAIN);
    expect(hints()).not.toContain("Send");
    view.key("send");
    expect(view.posted.some(({ type }) => type === "send")).toBe(false);
    // A new task goes elsewhere.
    fireEvent.click(screen.getByRole("radio", { name: "New task" }));
    expect(field().readOnly).toBe(false);
    expect(under()).toBeUndefined();
  });

  it("takes the message for Codex once its turn is over: LEMON goes on with the session", () => {
    for (const state of ["idle", "ended"] as const) {
      const view = mountSession(withSession({ ...codex, hooked: false, state }), { keys });
      fireEvent.change(field(), { target: { value: "Also update the docs." } });
      expect(field().readOnly, state).toBe(false);
      expect(button(/^Continue in LEMON/).disabled, state).toBe(false);
      expect(under(), state).toBeUndefined();
      view.key("send");
      expect(view.posted.filter(({ type }) => type === "send")).toMatchObject([
        { text: "Also update the docs." },
      ]);
      view.unmount();
    }
  });

  it("leaves the message of Claude Code and Cursor as it is: neither needs a hook", () => {
    const claude = mountSession(withSession({ hooked: false, state: "idle" }));
    fireEvent.change(field(), { target: { value: "Go on" } });
    expect(button(/^Continue in LEMON/).disabled).toBe(false);
    expect(under()).toBeUndefined();
    claude.unmount();
    mountSession(withSession({ actor: "cursor", tool: "cursor", hooked: false }));
    expect(field().readOnly).toBe(false);
    expect(under()).toBeUndefined();
  });

  it("can still continue one that is paused", () => {
    const view = mountSession(withSession({ ...codex, hooked: false, state: "paused" }), { keys });
    expect(button(/^Stop/).disabled).toBe(true);
    fireEvent.click(button(/^Continue/));
    view.key("pause");
    expect(view.posted.filter(({ type }) => type === "continue")).toHaveLength(2);
  });

  it("changes nothing once a hook ran, in a session LEMON reaches itself, or of an older host", () => {
    for (const change of [
      { ...codex, hooked: true },
      { ...codex, control: "attached" as const, hooked: false },
      { ...codex, control: "driven" as const, hooked: false },
      codex,
    ]) {
      const view = mountSession(withSession(change), { keys });
      expect(button(/^Pause/).disabled, JSON.stringify(change)).toBe(false);
      expect(note("noHooks")).toBeUndefined();
      expect(field().readOnly).toBe(false);
      expect(under()).toBeUndefined();
      expect(hints()).toContain("Pause");
      view.unmount();
    }
  });
});
