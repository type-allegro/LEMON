import { describe, expect, it } from "vitest";
import { windowMessage } from "./messages";

const APPROVAL = "a-0123456789abcdef";
const rule = {
  match: { commandPrefix: ["npm", "install"] },
  agent: "claude-code",
  session: null,
  risk: [],
};
const base = { type: "approve", host: "local", approval: APPROVAL };

it("passes a start with no workspace only for the folder of this window (section 6.5)", () => {
  const tools = { edit: "ask", bash: "ask", web: "ask" };
  const start = { type: "start", tool: "codex", mode: "direct", prompt: "Add one test", tools };
  const passes = (host: string, workspace: unknown) =>
    windowMessage({ ...start, host, workspace }) !== null;
  expect(passes("local", "w1") && passes("desktop", "dw1") && passes("local", null)).toBe(true);
  expect(passes("desktop", null) || passes("local", "") || passes("local", undefined)).toBe(false);
});

describe("windowMessage: approval messages (section 23.3)", () => {
  it("passes Always allow with the rule it saves (section 8.4)", () => {
    const message = { ...base, decision: "allowAlways", rule };
    expect(windowMessage(message)).toEqual(message);
  });

  it("passes Only for this session with its session rule", () => {
    const message = { ...base, decision: "allowSession", rule: { ...rule, session: 4 } };
    expect(windowMessage(message)).toEqual(message);
  });

  it("refuses a rule on a denial or a single allow, and a malformed rule", () => {
    expect(windowMessage({ ...base, decision: "deny", rule })).toBeNull();
    expect(windowMessage({ ...base, decision: "allow", rule })).toBeNull();
    const bad = [
      { ...rule, extra: 1 },
      { ...rule, session: -1 },
      { ...rule, match: { commandPrefix: "npm install" } },
      { ...rule, agent: "someone" },
      { ...rule, risk: ["unknown-kind"] },
    ];
    for (const each of bad)
      expect(windowMessage({ ...base, decision: "allowAlways", rule: each })).toBeNull();
  });

  it("passes a plain allow and a denial with a reason, and refuses a reason on an allow", () => {
    expect(windowMessage({ ...base, decision: "allow" })).not.toBeNull();
    expect(
      windowMessage({ ...base, decision: "deny", reason: "Not this package." }),
    ).not.toBeNull();
    expect(windowMessage({ ...base, decision: "allow", reason: "Fine." })).toBeNull();
  });

  it("passes an edited rule from the rules list (saveRule)", () => {
    const saved = {
      id: "r-0123456789abcdef",
      workspace: "w-0123456789abcdef",
      agent: "codex",
      toolName: "Bash",
      match: { commandPrefix: ["cargo", "test"] },
      session: null,
      risk: [],
      created: 1_766_000_000_000,
      seq: 7,
    };
    const message = { type: "saveRule", host: "local", rule: saved };
    expect(windowMessage(message)).toEqual(message);
    expect(windowMessage({ ...message, rule: { ...saved, id: "r1" } })).toBeNull();
  });

  it("passes removeRule with a rule ID only", () => {
    expect(
      windowMessage({ type: "removeRule", host: "local", rule: "r-0123456789abcdef" }),
    ).toEqual({ type: "removeRule", host: "local", rule: "r-0123456789abcdef" });
    expect(windowMessage({ type: "removeRule", host: "local", rule: "r1" })).toBeNull();
  });

  it("passes an answer longer than 500 characters, and exactly one of answer, option, dismiss", () => {
    const question = { type: "answer", host: "local", question: "q-12" };
    const long = "x".repeat(2_000);
    expect(windowMessage({ ...question, answer: long })).toEqual({ ...question, answer: long });
    expect(windowMessage({ ...question, option: 1 })).not.toBeNull();
    expect(windowMessage({ ...question, dismiss: true })).not.toBeNull();
    expect(windowMessage({ ...question, option: 1, dismiss: true })).toBeNull();
  });
});

describe("the texts of the composer (section 6.5)", () => {
  it("takes the request of a text and what the page says of one that is held", () => {
    const send = { type: "send", host: "local", session: 1, text: "Go on" };
    expect(windowMessage({ ...send, request: "r-1" })).toEqual({ ...send, request: "r-1" });
    for (const request of [3, "x".repeat(65), null])
      expect(windowMessage({ ...send, request }), String(request)).toBeNull();
    for (const action of ["takeBack", "tryAgain", "restored"])
      expect(windowMessage({ type: "outbox", action, id: "r-1" })).toEqual({
        type: "outbox",
        action,
        id: "r-1",
      });
    for (const bad of [
      { type: "outbox", action: "drop", id: "r-1" },
      { type: "outbox", action: "restored", id: "" },
      { type: "outbox", action: "restored" },
      { type: "outbox", id: "r-1" },
    ])
      expect(windowMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("keeps the request of a Run's form", () => {
    const run = {
      type: "newRun",
      host: "local",
      workspace: "w1",
      task: "Accept dates",
      agents: [{ tool: "codex" }],
      verify: "",
    };
    expect(windowMessage({ ...run, request: "r-1" })).toEqual({ ...run, request: "r-1" });
    expect(windowMessage({ ...run, request: 3 })).toBeNull();
  });
});
