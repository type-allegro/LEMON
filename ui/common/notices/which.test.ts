import { describe, expect, it } from "vitest";
import type { AgentState } from "../../../shared/bridge.ts";
import type { Call } from "../../../shared/app.ts";
import { call, plan, request, step } from "../../state/testing.ts";
import { lineOf, type Told } from "./which.ts";

const agent = (change: Partial<AgentState> = {}): AgentState => ({
  agent: "codex",
  version: "1.0.0",
  signedIn: "yes",
  connected: "yes",
  folders: [],
  trust: "ok",
  ...change,
});
const ended = (id: string, how: NonNullable<Call["ended"]>["how"], at: number): Call =>
  call(id, { state: "ended", ended: { at, how }, resume: `codex resume ${id}` });
const told = (change: Partial<Told> = {}): Told => ({
  agents: [agent()],
  calls: [],
  requests: [],
  project: "one",
  plan: null,
  closed: new Set(),
  ...change,
});

describe("the line about a conversation", () => {
  it("is not there while nothing has to be said", () => {
    expect(lineOf(told())).toBeNull();
    expect(lineOf(told({ agents: null, calls: [call("a")] }))).toBeNull();
  });

  it("says first that Codex has to trust the hook, then a new conversation, then an end", () => {
    const calls = [ended("a", "closed", 20), ended("b", "cleared", 10)];
    const all = told({ agents: [agent({ trust: "needed" })], calls });
    expect(lineOf(all)).toMatchObject({ kind: "trust" });
    expect(lineOf({ ...all, agents: [agent()] })).toMatchObject({
      kind: "cleared",
      call: calls[1],
    });
    expect(lineOf(told({ calls: [ended("a", "closed", 20)] }))).toMatchObject({ kind: "ended" });
  });

  it("says nothing of a new conversation where the conversations connect by themselves", () => {
    const calls = [ended("a", "closed", 20), ended("b", "cleared", 10)];
    // It is followed from its first hook: nothing has to be typed for it.
    expect(lineOf(told({ calls, joins: true }))).toMatchObject({ kind: "ended", call: calls[0] });
    expect(lineOf(told({ calls: calls.slice(1), joins: true }))).toBeNull();
    expect(lineOf(told({ calls: calls.slice(1), joins: false }))).toMatchObject({
      kind: "cleared",
    });
  });

  it("leaves an end with a step open to the card of a screen that has one", () => {
    const calls = [ended("a", "closed", 20)];
    const open = plan("p", [step("s", { state: "doing", owners: ["a"] })]);
    expect(lineOf(told({ calls, plan: open }))).toMatchObject({ kind: "ended" });
    expect(lineOf(told({ calls, plan: open, cards: true }))).toBeNull();
    // Without a step that stands still the screen has no card, and the line says it.
    const done = plan("p", [step("s", { state: "done", owners: ["a"] })]);
    expect(lineOf(told({ calls, plan: done, cards: true }))).toMatchObject({ kind: "ended" });
    // Another conversation still works on the step.
    const shared = plan("p", [step("s", { state: "doing", owners: ["a", "b"] })]);
    const both = [...calls, call("b", { called: 1 })];
    expect(lineOf(told({ calls: both, plan: shared, cards: true }))).toMatchObject({
      kind: "ended",
    });
  });

  it("speaks of the trust only for Codex, and only while it is connected", () => {
    expect(lineOf(told({ agents: [agent({ agent: "cursor", trust: "needed" })] }))).toBeNull();
    expect(lineOf(told({ agents: [agent({ trust: "needed", connected: "no" })] }))).toBeNull();
    expect(lineOf(told({ agents: [agent({ trust: "unknown" })] }))).toBeNull();
  });

  it("takes each way a conversation can end", () => {
    const kinds = (["closed", "gone", "cleared", "switched"] as const).map(
      (how) => lineOf(told({ calls: [ended("a", how, 5)] }))?.kind,
    );
    expect(kinds).toEqual(["ended", "ended", "cleared", "cleared"]);
  });

  it("says where a plan is started once the turn is over that asked for it", () => {
    const [asked, other] = [call("a", { state: "idle", called: 5 }), call("b", { state: "idle" })];
    const proposed = plan("p", [step("s")], { state: "proposed", seq: 3 });
    const all = told({ calls: [other, asked], plan: proposed });
    expect(lineOf(all)).toEqual({ kind: "proposed", id: "proposed p 3", call: asked });
    // It can still be started in the window, its agent is at it, or it was started.
    const waits = request("r", { kind: "plan" });
    expect(lineOf({ ...all, requests: [waits] })).toBeNull();
    expect(lineOf({ ...all, requests: [{ ...waits, state: "ended" }] })).not.toBeNull();
    expect(lineOf({ ...all, requests: [{ ...waits, project: "two" }] })).not.toBeNull();
    expect(lineOf({ ...all, calls: [asked, call("b", { state: "working" })] })).toBeNull();
    const own = call("b", { state: "working", origin: "app" });
    expect(lineOf({ ...all, calls: [asked, own] })).toBeNull();
    expect(lineOf({ ...all, calls: [asked, { ...own, project: "two" }] })).not.toBeNull();
    expect(lineOf({ ...all, plan: { ...proposed, state: "active" } })).toBeNull();
    // Of several conversations the one that made the plan knows it best.
    const by = { kind: "claim", conversation: other.id, at: 1 } as const;
    const others = { ...proposed, steps: [step("s", { by })] };
    expect(lineOf({ ...all, plan: others })).toMatchObject({ call: other });
    expect(lineOf({ ...all, calls: [asked], plan: others })).toMatchObject({ call: asked });
    // Closed for this plan, and there again for the next one.
    const closed = new Set(["proposed p 3"]);
    expect(lineOf({ ...all, closed })).toBeNull();
    expect(lineOf({ ...all, closed, plan: { ...proposed, seq: 4 } })).not.toBeNull();
    // A conversation that is over takes no word any more.
    expect(lineOf({ ...all, calls: [ended("a", "closed", 9)] })).toMatchObject({ kind: "ended" });
    expect(lineOf({ ...all, calls: [asked, ended("b", "closed", 9)] })?.kind).toBe("proposed");
  });

  it("is about the project on screen and about conversations that were called", () => {
    const other = { ...ended("a", "closed", 5), project: "two" };
    const own = { ...ended("b", "closed", 5), origin: "app" as const };
    expect(lineOf(told({ calls: [other, own] }))).toBeNull();
    expect(lineOf(told({ calls: [other], project: "two" }))).toMatchObject({ call: other });
    expect(lineOf(told({ calls: [other], project: null }))).toBeNull();
  });

  it("is about the end that came last", () => {
    const calls = [ended("a", "closed", 5), ended("b", "closed", 9), ended("c", "gone", 7)];
    expect(lineOf(told({ calls }))).toMatchObject({ call: calls[1] });
  });

  it("goes when the conversation goes on, or another one calls after it", () => {
    const old = ended("a", "closed", 5);
    expect(lineOf(told({ calls: [{ ...old, state: "idle", ended: null }] }))).toBeNull();
    expect(lineOf(told({ calls: [old, call("b", { called: 6 })] }))).toBeNull();
    expect(lineOf(told({ calls: [old, call("b", { called: 4 })] }))).toMatchObject({ call: old });
  });

  it("goes when a conversation that was called before took the place in the terminal", () => {
    const left = ended("a", "switched", 5);
    expect(lineOf(told({ calls: [left, call("b", { called: 1 })] }))).toBeNull();
    const elsewhere = call("b", { called: 1, agent: "claude-code" });
    expect(lineOf(told({ calls: [left, elsewhere] }))).toMatchObject({ kind: "cleared" });
  });

  it("stays closed until something changes for that conversation", () => {
    const calls = [ended("a", "closed", 5)];
    const line = lineOf(told({ calls }));
    expect(line).toMatchObject({ kind: "ended" });
    const closed = new Set([line?.id ?? ""]);
    expect(lineOf(told({ calls, closed }))).toBeNull();
    expect(lineOf(told({ calls: [ended("a", "closed", 8)], closed }))).toMatchObject({
      kind: "ended",
    });
  });

  it("gives way to the other lines once the one about the trust was closed", () => {
    const calls = [ended("a", "closed", 5)];
    const all = told({ agents: [agent({ trust: "needed" })], calls });
    const line = lineOf(all);
    expect(line).toMatchObject({ kind: "trust" });
    const closed = new Set([line?.id ?? ""]);
    expect(lineOf({ ...all, closed })).toMatchObject({ kind: "ended" });
    expect(lineOf({ ...all, calls: [], closed })).toBeNull();
  });

  it("does not go back to an older end when the last one was closed", () => {
    const calls = [ended("a", "closed", 5), ended("b", "closed", 9)];
    const line = lineOf(told({ calls }));
    expect(lineOf(told({ calls, closed: new Set([line?.id ?? ""]) }))).toBeNull();
  });
});
