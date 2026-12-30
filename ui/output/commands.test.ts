// The commands of a step out of its events, now and at an earlier moment.
import { describe, expect, it } from "vitest";
import type { AppEvent, Call } from "../../shared/app.ts";
import { commandsOf, shownOf } from "./commands.ts";

const CALL = "claude-code/t1";
const event = (id: number, at: number, more: Partial<AppEvent> = {}): AppEvent => ({
  ...{ id, at, until: at + 10, call: CALL, subagent: null, actor: "claude-code", kind: "run" },
  ...{ ok: true, files: [], created: [], deleted: [], lines: null, tests: null, step: "a" },
  ...{ prompt: null, text: { code: "event.line", args: { text: `run ${id}` }, text: `run ${id}` } },
  ...more,
});
const calls = (ended: number | null = null) =>
  [{ id: CALL, ended: ended === null ? null : { at: ended, by: "person" } }] as unknown as Call[];
const standing = (all: ReturnType<typeof commandsOf>) => all.map(({ id, stands }) => [id, stands]);

describe("the commands of a step", () => {
  it("are its runs and its checks, the newest first", () => {
    const events = [
      event(1, 100),
      event(2, 200, { kind: "read" }),
      event(3, 300, { kind: "check" }),
      event(4, 300),
      event(5, 400, { kind: "message" }),
    ];
    expect(commandsOf(events, calls()).map(({ id }) => id)).toEqual([4, 3, 1]);
  });

  it("have the mark of how they stand", () => {
    const events = [
      event(1, 100, { until: null, ok: null }),
      event(2, 90),
      event(3, 80, { ok: false }),
      event(4, 70, { ok: false, denied: true }),
      event(5, 60, { ok: null }),
    ];
    const commands = commandsOf(events, calls());
    expect(standing(commands)).toEqual([
      [1, "running"],
      [2, "passed"],
      [3, "failed"],
      [4, "denied"],
      [5, "ended"],
    ]);
    expect(commands.map(({ runs }) => runs)).toEqual([true, false, false, false, false]);
  });

  it("run no more once their conversation has ended", () => {
    const [command] = commandsOf([event(1, 100, { until: null, ok: null })], calls(150));
    expect(command).toMatchObject({ stands: "ended", runs: false });
  });

  it("are at an earlier moment those that had begun, as they stood then", () => {
    const events = [event(1, 100), event(2, 200, { ok: false }), event(3, 300)];
    const commands = commandsOf(events, calls(), 205);
    expect(standing(commands)).toEqual([
      [2, "running"],
      [1, "passed"],
    ]);
    // Its output is read as the record has it now, and there it has ended.
    expect(commands[0]!.runs).toBe(false);
    expect(standing(commandsOf(events, calls(), 210))[0]).toEqual([2, "failed"]);
  });

  it("have another end when it was told", () => {
    const running = event(1, 100, { until: null, ok: null });
    const [before] = commandsOf([running], calls());
    const [still] = commandsOf([{ ...running }], calls());
    const [after] = commandsOf([event(1, 100, { ok: false })], calls());
    expect(still!.end).toBe(before!.end);
    expect(after!.end).not.toBe(before!.end);
  });

  it("name the command alone where the host has words around it", () => {
    const text = {
      code: "event.check.stopped",
      args: { command: "npm test" },
      text: "Stopped: npm test",
    };
    const unknown = { code: "event.new", args: {}, text: "npm run new" };
    const events = [event(1, 100, { text }), event(2, 50, { text: unknown })];
    expect(commandsOf(events, calls()).map((one) => one.text)).toEqual(["npm test", "npm run new"]);
  });
});

describe("the commands that are shown", () => {
  const commands = commandsOf(
    [1, 2, 3, 4, 5].map((id) => event(id, id * 100)),
    calls(),
  );
  const ids = (isAll: boolean, ...open: number[]) =>
    shownOf(commands, 3, isAll, new Set(open)).map(({ id }) => id);

  it("are the newest, and all when that was asked for", () => {
    expect(ids(false)).toEqual([5, 4, 3]);
    expect(ids(true)).toEqual([5, 4, 3, 2, 1]);
  });

  it("keep one whose output is open", () => {
    expect(ids(false, 1, 4)).toEqual([5, 4, 3, 1]);
  });
});
