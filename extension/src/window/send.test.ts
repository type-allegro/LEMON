// The composer's message to a session (docs/extension.md section 7.4).
import { describe, expect, it } from "vitest";
import type { Session } from "../shared/journal";
import { messageCalls, messageEffect, messageRoute, type MessageEffect } from "./send";

const ended = {
  id: 7,
  tool: "claude-code",
  control: "driven",
  state: "ended",
  process: null,
  now: null,
} as const;

describe("a composer message", () => {
  it("goes to an ended driven session as session.send alone: the host resumes it with the text", () => {
    expect(messageCalls(ended, "next step", "c1")).toEqual([
      ["session.send", { session: 7, text: "next step", change: "c1" }],
    ]);
    expect(messageCalls({ ...ended, tool: "codex" }, "next step", "c1")).toEqual([
      ["session.send", { session: 7, text: "next step", change: "c1" }],
    ]);
  });

  it("goes to an idle or ended Claude Code session seen through hooks without session.resume", () => {
    for (const state of ["ended", "idle"] as const) {
      const calls = messageCalls({ ...ended, control: "observed", state }, "go on", "c2");
      expect(calls.map(([method]) => method)).toEqual(["session.send"]);
    }
  });

  it("steers a running driven session and continues a paused one through session.send", () => {
    for (const state of ["running", "paused", "idle"] as const) {
      expect(messageRoute({ ...ended, state })).toBe("send");
    }
  });

  it("waits while hook-recorded Claude Code runs its own turn, and sends nothing to Cursor", () => {
    expect(messageRoute({ ...ended, control: "observed", state: "running" })).toBe("wait");
    expect(messageCalls({ ...ended, control: "observed", state: "running" }, "x", "c")).toEqual([]);
    // Paused at its hooks (section 4.13) its own turn is still open: the host refuses the message.
    expect(messageRoute({ ...ended, control: "observed", state: "paused" })).toBe("wait");
    expect(messageRoute({ ...ended, tool: "cursor", control: "observed" })).toBe("none");
  });

  it("continues a Codex session that is paused at its hooks", () => {
    const codex = { ...ended, tool: "codex", control: "observed", state: "paused" } as const;
    expect(messageRoute(codex)).toBe("send");
  });
});

describe("what a message does", () => {
  type Row = [
    running: MessageEffect,
    idle: MessageEffect,
    paused: MessageEffect,
    ended: MessageEffect,
  ];
  const own: Row = ["atEnd", "here", "afterContinue", "here"];
  const led: Row = ["steer", "turn", "continue", "resume"];
  const hooks: Row = ["atCall", "here", "continue", "here"];
  const copy: Row = ["copy", "copy", "copy", "copy"];
  // Every tool with every control, as `session.send` of the host branches (host/src/session/mod.rs).
  const table: [Session["tool"], Session["control"], Row][] = [
    ["claude-code", "driven", led],
    ["claude-code", "attached", own],
    ["claude-code", "observed", own],
    ["claude-code", null, own],
    ["codex", "driven", led],
    ["codex", "attached", led],
    ["codex", "observed", hooks],
    ["codex", null, hooks],
    ["cursor", "driven", copy],
    ["cursor", "attached", copy],
    ["cursor", "observed", copy],
    ["cursor", null, copy],
  ];
  const states = ["running", "idle", "paused", "ended"] as const;
  const routes: Partial<Record<MessageEffect, string>> = {
    atEnd: "wait",
    afterContinue: "wait",
    copy: "none",
  };

  it("is one of the ways of the host for every tool, control and state, and the route follows", () => {
    for (const [tool, control, row] of table)
      for (const [index, state] of states.entries()) {
        const session = { ...ended, tool, control, state, hooked: true };
        const name = `${tool} ${control} ${state}`;
        expect(messageEffect(session), name).toBe(row[index]);
        expect(messageRoute(session), name).toBe(routes[row[index]!] ?? "send");
      }
  });

  it("follows the process of a session LEMON leads", () => {
    const states: [string, MessageEffect][] = [
      ["starting", "steer"],
      ["running", "steer"],
      ["waiting", "steer"],
      ["pausing", "continue"],
      ["paused", "continue"],
      ["idle", "turn"],
      ["failed", "resume"],
      ["interrupted", "resume"],
      ["ended", "resume"],
    ];
    for (const [state, effect] of states) {
      const process = { state } as Session["process"];
      expect(messageEffect({ ...ended, state: "running", process }), state).toBe(effect);
    }
  });

  it("is nothing while a Codex session no hook of LEMON has run in is at work: the host refuses it", () => {
    const codex = { ...ended, tool: "codex", state: "running", hooked: false } as const;
    expect(messageEffect({ ...codex, control: "observed" })).toBe("unreachable");
    expect(messageEffect({ ...codex, control: "attached" })).toBe("steer");
    // Its turn is over: LEMON goes on with it, for which no hook is needed.
    for (const state of ["idle", "ended"] as const)
      expect(messageEffect({ ...codex, control: "observed", state }), state).toBe("here");
    // Claude Code takes the message once LEMON goes on with the session: no hook is needed.
    const claude = { ...codex, tool: "claude-code", control: "observed" } as const;
    expect(messageEffect(claude)).toBe("atEnd");
  });
});
