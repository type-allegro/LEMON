import { describe, expect, it } from "vitest";
import type { AgentFile, AgentState } from "../../../shared/bridge.ts";
import { addsOf, buttonsOf, canConnect, newFolders, problemsOf, stateOf } from "./agent.ts";

const file = (path: string, change: Partial<AgentFile> = {}): AgentFile => ({
  path,
  adds: ["hooks"],
  state: "connected",
  problem: null,
  ...change,
});
const agent = (change: Partial<AgentState> = {}): AgentState => ({
  agent: "codex",
  version: "1.2.3",
  signedIn: "yes",
  connected: "yes",
  folders: [{ path: "~/.codex", files: [file("~/.codex/hooks.json")] }],
  trust: "ok",
  ...change,
});

describe("an agent that can be connected", () => {
  it("is installed and not signed out", () => {
    expect(canConnect(agent())).toBe(true);
    expect(canConnect(agent({ version: null }))).toBe(false);
    expect(canConnect(agent({ signedIn: "no" }))).toBe(false);
  });

  it("is one that did not answer too: nobody said that it is signed out", () => {
    expect(canConnect(agent({ version: "", signedIn: "unknown" }))).toBe(true);
  });
});

describe("the state of an agent", () => {
  it("is its version and what matters most", () => {
    expect(stateOf(agent())).toBe("1.2.3, connected");
    expect(stateOf(agent({ connected: "part" }))).toBe("1.2.3, partly connected");
    expect(stateOf(agent({ connected: "no" }))).toBe("1.2.3, not connected");
    expect(stateOf(agent({ signedIn: "no" }))).toBe("1.2.3, signed out");
    expect(stateOf(agent({ version: "" }))).toBe("connected");
    expect(stateOf(agent({ version: null, connected: "no" }))).toBe("not on this computer");
  });

  it("offers what can be done about it", () => {
    expect(buttonsOf(agent())).toEqual(["disconnect"]);
    expect(buttonsOf(agent({ connected: "no" }))).toEqual(["connect"]);
    expect(buttonsOf(agent({ connected: "part" }))).toEqual(["connect", "disconnect"]);
    expect(buttonsOf(agent({ connected: "no", signedIn: "no" }))).toEqual(["signIn"]);
    expect(buttonsOf(agent({ signedIn: "no" }))).toEqual(["signIn", "disconnect"]);
    expect(buttonsOf(agent({ connected: "no", version: null }))).toEqual(["install"]);
    expect(buttonsOf(agent({ version: null }))).toEqual(["install", "disconnect"]);
  });
});

describe("a file of an agent", () => {
  it("says what is added, in the words for its agent", () => {
    expect(addsOf("claude-code", file("a", { adds: ["hooks", "permission"] }))).toBe(
      "sends the call and requests to LEMON",
    );
    expect(addsOf("codex", file("a"))).toBe("sends work and requests to LEMON");
    expect(addsOf("codex", file("a", { adds: ["server"] }))).toBe("LEMON’s tools");
    expect(addsOf("codex", file("a", { adds: ["skill"] }))).toBe("the $lemon command");
    expect(addsOf("cursor", file("a", { adds: ["skill"] }))).toBe("the /lemon command");
    expect(addsOf("cursor", file("a", { adds: ["permission"] }))).toBe("allows LEMON’s tools");
  });

  it("tells the two files of a project apart", () => {
    const rule = (path: string) => addsOf("cursor", file(path, { adds: ["rule"] }));
    expect(rule("~/a/.cursor/rules/lemonade.mdc")).toBe("how to report to LEMON");
    expect(rule("~/a/.git/info/exclude")).toBe("keeps that file out of git");
    expect(rule("~\\a\\.git\\info\\exclude")).toBe("keeps that file out of git");
  });

  it("has one line for each problem, also for one that was only met while writing", () => {
    const broken = file("~/.codex/config.toml", { problem: "Read-only." });
    const one = agent({ folders: [{ path: "~/.codex", files: [file("a"), broken] }] });
    const failed = [
      { agent: "codex" as const, path: "~/.codex/config.toml", reason: "Read-only file." },
      { agent: "codex" as const, path: "~/.codex/hooks.json", reason: "Busy." },
      { agent: "cursor" as const, path: "~/.cursor/mcp.json", reason: "Busy." },
    ];
    expect(problemsOf(one, failed)).toEqual([
      { path: "~/.codex/config.toml", reason: "Read-only file." },
      { path: "~/.codex/hooks.json", reason: "Busy." },
    ]);
    expect(problemsOf(one, [])).toEqual([{ path: "~/.codex/config.toml", reason: "Read-only." }]);
  });
});

describe("a folder that turned up later", () => {
  const later = {
    path: "~/.codex-work",
    files: [file("~/.codex-work/hooks.json", { state: "absent" })],
  };

  it("is one without LEMON beside one that has it", () => {
    const folders = [...agent().folders, later];
    expect(newFolders(agent({ connected: "part", folders }))).toEqual(["~/.codex-work"]);
  });

  it("is not told for an agent that is not connected, or for the rule of a project", () => {
    expect(newFolders(agent({ connected: "no", folders: [later] }))).toEqual([]);
    const rule = {
      path: "~/a",
      files: [file("~/a/.cursor/rules/x.mdc", { adds: ["rule"], state: "absent" })],
    };
    expect(newFolders(agent({ folders: [...agent().folders, rule] }))).toEqual([]);
  });
});
