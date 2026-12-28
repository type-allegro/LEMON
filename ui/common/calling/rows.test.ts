import { describe, expect, test } from "vitest";
import type { AgentState } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { rowsOf } from "./rows.ts";

type Said = Pick<AgentState, "version" | "connected">;
const HERE = { version: "1.0.0", connected: "no" } satisfies Said;
const CONNECTED = { version: "1.0.0", connected: "yes" } satisfies Said;
const MISSING = { version: null, connected: "no" } satisfies Said;

const agents = (said: Record<Tool, Said>): AgentState[] =>
  (Object.keys(said) as Tool[]).map((agent) => ({
    agent,
    signedIn: "yes",
    folders: [],
    trust: "ok",
    ...said[agent],
  }));

const CLAUDE = { agent: "claude-code", text: "/lemon app" };
const CODEX = { agent: "codex", text: "$lemon app" };

describe("the agents of the start", () => {
  test("Claude Code and Codex with their commands, also while nobody has looked", () => {
    expect(rowsOf(null)).toEqual([CLAUDE, CODEX]);
    const all = agents({ "claude-code": CONNECTED, codex: CONNECTED, cursor: CONNECTED });
    expect(rowsOf(all)).toEqual([CLAUDE, CODEX]);
  });

  test("one that is not connected has no command", () => {
    const one = agents({ "claude-code": CONNECTED, codex: HERE, cursor: HERE });
    expect(rowsOf(one)).toEqual([CLAUDE, { agent: "codex", text: null }]);
  });

  test("one that is not on this computer has no row, unless it is still connected", () => {
    const one = agents({ "claude-code": MISSING, codex: CONNECTED, cursor: MISSING });
    expect(rowsOf(one)).toEqual([CODEX]);
    const gone = agents({
      "claude-code": CONNECTED,
      codex: { version: null, connected: "part" },
      cursor: MISSING,
    });
    expect(rowsOf(gone)).toEqual([CLAUDE, CODEX]);
  });

  test("Cursor stands there when it is the only one that is connected", () => {
    const only = agents({ "claude-code": HERE, codex: MISSING, cursor: CONNECTED });
    expect(rowsOf(only)).toEqual([
      { agent: "claude-code", text: null },
      { agent: "cursor", text: "/lemon app" },
    ]);
  });

  test("nobody while none is connected", () => {
    expect(rowsOf(agents({ "claude-code": HERE, codex: HERE, cursor: MISSING }))).toEqual([]);
  });
});
