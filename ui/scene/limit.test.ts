// A step whose conversation is at a usage limit (docs/inside.md section 10): when the scene says so, its
// mark, and what the rows of the agents say of the conversation.
import { describe, expect, it } from "vitest";
import type { Limit } from "../../shared/app.ts";
import { agentsNow } from "../timeline/bench/agents.ts";
import { doesOf } from "../timeline/board/pieces.ts";
import { doesWord } from "../timeline/board/words.ts";
import { markOf } from "./mark.ts";
import { scenePast } from "./past.ts";
import { sceneNow } from "./scene.ts";
import { A, asks, B, did, madeCall, madeStep, min, told } from "./testing.ts";

const limit = (at = 8): Limit => ({ at: min(at), text: "At the limit.", until: min(120) });
const stopped = (id: string, at?: number) => madeCall(id, { state: "idle", limit: limit(at) });
const works = (id: string) => madeCall(id, { state: "working" });
const OTHER = "claude-code/z";

const limits = (all: ReturnType<typeof told>) =>
  sceneNow(all, min(10)).steps.map(({ look, limit: since }) => [look, since]);

describe("a step", () => {
  it("is at the limit of the conversation that works on it, and is still being done", () => {
    const steps = [did("done", 0, 5), did("on", 5, null), madeStep("todo")];
    const all = told(steps, { calls: [stopped(A)] });
    expect(limits(all)).toEqual([
      ["done", null],
      ["doing", min(8)],
      ["todo", null],
    ]);
    const [done, on] = sceneNow(all, min(10)).steps;
    expect([done!, on!].map(markOf)).toEqual(["done", "limit"]);
    expect(sceneNow(all, min(10)).calls[0]).toMatchObject({ step: "on", limit: min(8) });
  });

  it("is at none once the conversation goes on, and for a host that does not say", () => {
    for (const call of [works(A), madeCall(A), madeCall(A, { limit: null })])
      expect(limits(told([did("on", 5, null)], { calls: [call] }))).toEqual([["doing", null]]);
    // A turn has begun, and the host takes the limit away a moment later.
    const begun = madeCall(A, { state: "working", limit: limit() });
    expect(limits(told([did("on", 5, null)], { calls: [begun] }))).toEqual([["doing", null]]);
  });

  it("goes on while another conversation works on it", () => {
    const steps = [did("on", 5, null, { owners: [A, B] })];
    expect(limits(told(steps, { calls: [stopped(A), works(B)] }))).toEqual([["doing", null]]);
    expect(limits(told(steps, { calls: [stopped(A, 7), stopped(B, 9)] }))).toEqual([
      ["doing", min(9)],
    ]);
    // The other one left it for a later step.
    const later = [...steps, did("later", 7, null, { owners: [B] })];
    expect(limits(told(later, { calls: [stopped(A), works(B)] }))).toEqual([
      ["doing", min(8)],
      ["doing", null],
    ]);
  });

  it("is so too when its only conversation began another one beside it", () => {
    const steps = [did("first", 2, null), did("last", 5, null)];
    expect(limits(told(steps, { calls: [stopped(A)] }))).toEqual([
      ["doing", min(8)],
      ["doing", min(8)],
    ]);
  });

  it("says first that it waits for the person, and that its conversation ended", () => {
    const waiting = told([did("on", 5, null)], {
      calls: [stopped(A)],
      requests: [asks("q", "on", 6)],
    });
    expect(limits(waiting)).toEqual([["waiting", null]]);
    const ended = { at: min(9), how: "closed" } as const;
    const gone = madeCall(A, { state: "ended", ended, limit: limit() });
    expect(limits(told([did("on", 5, null)], { calls: [gone] }))).toEqual([["stopped", null]]);
  });

  it("is at none at an earlier moment, of which nobody kept it", () => {
    const { steps, calls } = scenePast(told([did("on", 5, null)], { calls: [stopped(A)] }), min(9));
    expect(steps.map((step) => step.limit)).toEqual([null]);
    expect(calls.map((call) => call.limit)).toEqual([null]);
  });

  it("has the mark of an undo before that of a limit", () => {
    expect(markOf({ look: "todo", undone: 1, limit: null })).toBe("undone");
    expect(markOf({ look: "waiting", undone: null, limit: null })).toBe("waiting");
  });
});

describe("the rows of the agents", () => {
  const rows = (all: ReturnType<typeof told>) => {
    const scene = sceneNow(all, min(10));
    return {
      below: agentsNow(scene, []).map(({ does, call }) => [does, call]),
      board: doesWord(doesOf("claude-code", scene, [])),
    };
  };

  it("say it of an agent at a limit, on a step and on none", () => {
    const said = { below: [["limit", A]], board: "Usage limit reached" };
    expect(rows(told([did("on", 5, null)], { calls: [stopped(A)] }))).toEqual(said);
    expect(rows(told([did("over", 0, 5)], { calls: [stopped(A)] }))).toEqual(said);
  });

  it("say what another conversation of it does", () => {
    const steps = [did("on", 5, null), did("other", 6, null, { owners: [OTHER] })];
    expect(rows(told(steps, { calls: [stopped(A), works(OTHER)] }))).toEqual({
      ...{ below: [["work", OTHER]], board: "In progress" },
    });
  });
});
