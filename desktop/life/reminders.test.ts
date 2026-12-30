// The notifications at the end of a usage limit (docs/inside.md section 10), with a clock, a host and a
// notification of the test, and a folder of the test.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppState, Call } from "../../shared/app.ts";
import type { Reminder } from "../../shared/bridge.ts";
import { setLanguage, tc } from "../../ui/l10n/index.ts";
import { AHEAD_MS as AHEAD_OF_PAGE } from "../../ui/say/until.ts";
import { call, project, state } from "../../ui/state/testing.ts";
import { holds, isWindows } from "../files.test.ts";
import type { Ask } from "../host/work.ts";
import type { Notice } from "./notices.ts";
import { AHEAD_MS, MOST, Reminders, SENTENCES } from "./reminders.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2026, 11, 29, 12);
const LIMIT = NOON - 5 * MINUTE;
const A = "claude-code/a";

const atLimit = (id: string, at = LIMIT, more: Partial<Call> = {}) =>
  call(id, {
    ...{ agent: "claude-code", state: "idle", title: `Work ${id}`, project: "p" },
    limit: { at, text: "You’ve reached your limit.", until: NOON + 2 * HOUR },
    ...more,
  });

let folder = "";
let file = "";
beforeEach(() => {
  setLanguage("en");
  folder = mkdtempSync(join(tmpdir(), "lemon reminders 알림 "));
  file = join(folder, "reminders.json");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const saved = () => JSON.parse(readFileSync(file, "utf8")) as Reminder[];

/** A LEMON of the test on this file. Another one after it is the next start. */
function rig({ now = NOON, calls = [atLimit(A)] as Call[], isThere = true } = {}) {
  let time = now;
  let timers: { at: number; work: () => void }[] = [];
  const told: Notice[] = [];
  const sent: Reminder[][] = [];
  const lines: string[] = [];
  const host = { calls, isThere, asked: 0 };
  const ask = ((_method: string) => {
    host.asked += 1;
    if (!host.isThere) return Promise.reject(new Error("nobody"));
    const answer: AppState = state(1, {
      projects: [project("p", { name: "expense-cli" })],
      calls: host.calls,
    });
    return Promise.resolve(structuredClone(answer));
  }) as unknown as Ask;
  const reminders = new Reminders({
    ...{ file, ask, tell: (notice) => void told.push(notice) },
    ...{ send: (list) => void sent.push(list), log: (line) => void lines.push(line) },
    clock: {
      now: () => time,
      later(ms, work) {
        const timer = { at: time + ms, work };
        timers.push(timer);
        return () => void (timers = timers.filter((one) => one !== timer));
      },
    },
  });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return {
    ...{ reminders, told, sent, lines, host, settle },
    timers: () => timers.length,
    async start() {
      reminders.start();
      await settle();
    },
    /** The clock goes on, and each timer has its turn at its time. */
    async pass(ms: number) {
      const end = time + ms;
      for (;;) {
        const next = timers.toSorted((a, b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        timers = timers.filter((one) => one !== next);
        time = Math.max(time, next.at);
        next.work();
        await settle();
      }
      time = end;
    },
    /** The computer sleeps: the clock goes on, and no timer has its turn. */
    sleep(ms: number) {
      time += ms;
    },
  };
}
const refused = (code: string) => expect.objectContaining({ code: `limit.refused.${code}` });

describe("a reminder", () => {
  it("is kept with what its notification says, and told to the page", async () => {
    const { reminders, sent } = rig();
    expect(reminders.current).toEqual([]);
    await reminders.set(A, NOON + HOUR);
    expect(reminders.current).toEqual([{ call: A, at: NOON + HOUR }]);
    expect(sent).toEqual([[{ call: A, at: NOON + HOUR }]]);
    expect(saved()).toEqual([
      {
        ...{ call: A, at: NOON + HOUR, limit: LIMIT, agent: "claude-code", title: `Work ${A}` },
        project: { id: "p", name: "expense-cli" },
      },
    ]);
  });

  it("is one for each conversation: a second one takes the place of the first", async () => {
    const { reminders } = rig({ calls: [atLimit(A), atLimit("codex/b")] });
    await reminders.set(A, NOON + HOUR);
    await reminders.set("codex/b", NOON + HOUR);
    await reminders.set(A, NOON + 2 * HOUR);
    expect(reminders.current).toEqual([
      { call: "codex/b", at: NOON + HOUR },
      { call: A, at: NOON + 2 * HOUR },
    ]);
  });

  it("is taken away with null, also while the host is away, and shown no more", async () => {
    const one = rig();
    await one.reminders.set(A, NOON + HOUR);
    one.host.isThere = false;
    await one.reminders.set(A, null);
    await one.reminders.set(A, null);
    expect(one.sent.at(-1)).toEqual([]);
    expect(one.sent).toHaveLength(2);
    expect(saved()).toEqual([]);
    await one.pass(3 * HOUR);
    expect(one.told).toEqual([]);
    expect(one.timers()).toBe(0);
  });

  it("shows its notification at its time, once", async () => {
    const one = rig();
    await one.start();
    await one.reminders.set(A, NOON + HOUR);
    await one.pass(HOUR - 1);
    expect(one.told).toEqual([]);
    await one.pass(1);
    expect(one.told).toEqual([
      {
        title: "expense-cli",
        body: `Claude Code is free again: Work ${A}`,
        about: { project: "p", call: A, requests: [] },
      },
    ]);
    expect(saved()).toEqual([]);
    expect(one.sent.at(-1)).toEqual([]);
    await one.pass(5 * HOUR);
    expect(one.told).toHaveLength(1);
    // The next start knows nothing of it.
    const next = rig({ now: NOON + 6 * HOUR });
    await next.start();
    await next.pass(HOUR);
    expect(next.told).toEqual([]);
  });

  it("says it in the language of then, with the names it knew", async () => {
    const one = rig({ calls: [atLimit(A, LIMIT, { title: `A  long\n${"title ".repeat(60)}` })] });
    await one.reminders.set(A, NOON + HOUR);
    setLanguage("ko");
    await one.pass(HOUR);
    const [notice] = one.told;
    expect(notice!.body).toMatch(/^Claude Code의 한도가 풀렸습니다: A long title .*…$/);
    expect(notice!.body.length).toBeLessThan(200);
  });

  it("has no title to name, and no project", async () => {
    const one = rig({ calls: [atLimit(A, LIMIT, { title: " ", project: "gone" })] });
    await one.reminders.set(A, NOON + HOUR);
    await one.pass(HOUR);
    expect(one.told[0]).toMatchObject({ title: "LEMON", body: "Claude Code is free again" });
  });

  it("comes within a minute after the computer slept over its time", async () => {
    const one = rig();
    await one.reminders.set(A, NOON + 2 * HOUR);
    one.sleep(5 * HOUR);
    await one.pass(MINUTE);
    expect(one.told).toHaveLength(1);
  });
});

describe("a start after the time", () => {
  it("shows it once", async () => {
    await rig().reminders.set(A, NOON + HOUR);
    const next = rig({ now: NOON + 9 * HOUR });
    expect(next.reminders.current).toEqual([{ call: A, at: NOON + HOUR }]);
    await next.start();
    expect(next.told).toHaveLength(1);
    expect(next.sent.at(-1)).toEqual([]);
    const last = rig({ now: NOON + 10 * HOUR });
    await last.start();
    expect(last.told).toEqual([]);
  });

  it("waits for the host, which knows whether the conversation went on", async () => {
    await rig().reminders.set(A, NOON + HOUR);
    const next = rig({ now: NOON + 9 * HOUR, isThere: false });
    await next.start();
    await next.pass(20_000);
    expect(next.told).toEqual([]);
    next.host.calls = [call(A, { limit: null })];
    next.host.isThere = true;
    await next.pass(5_000);
    expect(next.told).toEqual([]);
    expect(next.reminders.current).toEqual([]);
  });

  it("shows it all the same when no host comes", async () => {
    await rig().reminders.set(A, NOON + HOUR);
    const next = rig({ now: NOON + 9 * HOUR, isThere: false });
    await next.start();
    await next.pass(70_000);
    expect(next.told).toHaveLength(1);
  });
});

describe("a conversation that went on", () => {
  it("takes its reminder away without a notification", async () => {
    const one = rig({ calls: [atLimit(A), atLimit("codex/b")] });
    await one.reminders.set(A, NOON + HOUR);
    await one.reminders.set("codex/b", NOON + HOUR);
    one.host.calls = [atLimit(A, LIMIT, { limit: null, state: "working" }), atLimit("codex/b")];
    await one.reminders.look();
    expect(one.reminders.current).toEqual([{ call: "codex/b", at: NOON + HOUR }]);
    expect(saved()).toHaveLength(1);
    await one.pass(2 * HOUR);
    expect(one.told.map(({ about }) => about.call)).toEqual(["codex/b"]);
  });

  it("does so also when it reached another limit since", async () => {
    const one = rig();
    await one.reminders.set(A, NOON + HOUR);
    one.host.calls = [atLimit(A, NOON + 10 * MINUTE)];
    await one.reminders.look();
    expect(one.reminders.current).toEqual([]);
  });

  it("is asked for at the time itself, when no news told of it", async () => {
    const one = rig();
    await one.reminders.set(A, NOON + HOUR);
    one.host.calls = [atLimit(A, LIMIT, { limit: null })];
    await one.pass(HOUR);
    expect(one.told).toEqual([]);
    expect(one.reminders.current).toEqual([]);
  });

  it("is not one that the host does not name, that ended, or of which it says nothing", async () => {
    for (const calls of [[], [atLimit(A, LIMIT, { state: "ended" })], [call(A)]]) {
      const one = rig();
      await one.reminders.set(A, NOON + HOUR);
      one.host.calls = calls;
      await one.reminders.look();
      expect(one.reminders.current).toHaveLength(1);
      await one.pass(HOUR);
      expect(one.told).toHaveLength(1);
    }
  });

  it("costs the host no question while nothing waits, and one for many news", async () => {
    const one = rig();
    await one.reminders.look();
    expect(one.host.asked).toBe(0);
    await one.reminders.set(A, NOON + HOUR);
    await Promise.all(Array.from({ length: 50 }, () => one.reminders.look()));
    expect(one.host.asked).toBe(2);
  });
});

describe("what is refused, with a sentence", () => {
  it("is another time than one that lies ahead, eight days at most", async () => {
    const { reminders } = rig();
    await expect(reminders.set(A, NOON)).rejects.toEqual(refused("past"));
    await expect(reminders.set(A, NOON - 1)).rejects.toEqual(refused("past"));
    await expect(reminders.set(A, NOON + AHEAD_MS + 1)).rejects.toEqual(refused("far"));
    await reminders.set(A, NOON + AHEAD_MS);
    expect(reminders.current).toHaveLength(1);
  });

  it("is a conversation nobody knows, and one that is at no limit", async () => {
    const { reminders } = rig({ calls: [atLimit(A, LIMIT, { limit: null }), call("codex/b")] });
    await expect(reminders.set("cursor/x", NOON + HOUR)).rejects.toEqual(refused("unknown"));
    await expect(reminders.set(A, NOON + HOUR)).rejects.toEqual(refused("none"));
    await expect(reminders.set("codex/b", NOON + HOUR)).rejects.toEqual(refused("none"));
    expect(existsSync(file)).toBe(false);
  });

  it("is one more than the most, but not another time for one of them", async () => {
    const ids = Array.from({ length: MOST + 1 }, (_, i) => `codex/${i}`);
    const { reminders } = rig({ calls: ids.map((id) => atLimit(id)) });
    for (const id of ids.slice(0, MOST)) await reminders.set(id, NOON + HOUR);
    await expect(reminders.set(ids[MOST]!, NOON + HOUR)).rejects.toEqual(refused("many"));
    await reminders.set(ids[0]!, NOON + 2 * HOUR);
    expect(reminders.current).toHaveLength(MOST);
    await reminders.set(ids[1]!, null);
    await reminders.set(ids[MOST]!, NOON + HOUR);
    expect(reminders.current).toHaveLength(MOST);
  });

  it("is anything while no host is there, and a later wish still counts", async () => {
    const one = rig({ isThere: false });
    await expect(one.reminders.set(A, NOON + HOUR)).rejects.toThrow("nobody");
    one.host.isThere = true;
    await one.reminders.set(A, NOON + HOUR);
    expect(one.reminders.current).toHaveLength(1);
  });

  it("has every sentence in both languages", () => {
    for (const sentence of SENTENCES) {
      expect(tc(sentence)).toBe(sentence.text);
      setLanguage("ko");
      expect(tc(sentence)).toMatch(/[가-힣]/);
      setLanguage("en");
    }
    // The page offers no notification that is refused here.
    expect(AHEAD_OF_PAGE).toBe(AHEAD_MS);
  });
});

describe("the file", () => {
  it.each(["{", "[1, 2", '{"a": 1}', "null"])(
    "is begun anew when it is broken: %s",
    async (text) => {
      writeFileSync(file, text);
      const { reminders, lines } = rig();
      expect(reminders.current).toEqual([]);
      expect(lines).toHaveLength(1);
      await reminders.set(A, NOON + HOUR);
      expect(saved()).toHaveLength(1);
    },
  );

  it("keeps what is good in it", async () => {
    await rig().reminders.set(A, NOON + HOUR);
    const [good] = saved();
    const bad = [{ ...good, at: "soon" }, { ...good, agent: "x" }, { ...good, project: null }, 7];
    writeFileSync(file, JSON.stringify([...bad, good]));
    const { reminders, lines } = rig();
    expect(reminders.current).toEqual([{ call: A, at: NOON + HOUR }]);
    expect(lines[0]).toContain("4 left out");
  });

  it("refuses a wish that it cannot keep, and says nothing to the page", async () => {
    const one = rig();
    rmSync(folder, { recursive: true, force: true });
    await expect(one.reminders.set(A, NOON + HOUR)).rejects.toEqual(refused("kept"));
    expect(one.sent).toEqual([]);
    expect(one.reminders.current).toEqual([]);
  });

  it.runIf(isWindows)("is not written over while another program holds it", async () => {
    await rig().reminders.set(A, NOON + HOUR);
    const letGo = await holds(file);
    const one = rig({ calls: [atLimit(A), atLimit("codex/b")] });
    await expect(one.reminders.set("codex/b", NOON + HOUR)).rejects.toEqual(refused("kept"));
    await letGo();
    await one.reminders.set("codex/b", NOON + HOUR);
    expect(one.reminders.current.map((each) => each.call)).toEqual([A, "codex/b"]);
    expect(saved()).toHaveLength(2);
  });
});

it("does nothing more after the end", async () => {
  const one = rig();
  await one.start();
  await one.reminders.set(A, NOON + HOUR);
  one.reminders.end();
  await one.pass(3 * HOUR);
  expect(one.told).toEqual([]);
  expect(one.timers()).toBe(0);
  // It is still in the file for the next start.
  expect(saved()).toHaveLength(1);
});
