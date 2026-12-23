// A Run that waits for the person to set a verify command, in the Sessions view and the status bar
// (docs/extension.md sections 6.7 and 14.4, B05-1).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { windowFixture } from "../webview/session/fixture";
import { groupCounts, liveCount } from "../webview/session/presentation";
import { L10n } from "./l10n";
import type { Language, Messages } from "./shared/l10n";
import type { SessionRow } from "./shared/messages";
import { statusEntries } from "./statusbar";
import { groupItems, RunItem, RunNames, sessionItem, stateKey } from "./tree";

const NOW = Date.UTC(2026, 11, 22, 15, 0, 0);
const read = (area: string, language: Language): Messages =>
  JSON.parse(
    readFileSync(join(process.cwd(), "extension/l10n/src", `${area}.${language}.json`), "utf8"),
  ) as Messages;
const l10n = (language: Language) =>
  new L10n({
    displayLanguage: () => language,
    setting: () => language,
    bundle: (l) =>
      Object.assign(
        {},
        ...["common", "statusbar", "tree", "window", "risk"].map((area) => read(area, l)),
      ) as Messages,
    catalog: () => ({}),
    loaded: () => undefined,
  });

const row = (
  id: number,
  over: Partial<SessionRow["session"]> = {},
  more: Partial<SessionRow> = {},
) =>
  ({
    host: "local",
    session: {
      ...windowFixture().sessions[0]!.session,
      id,
      title: `Part ${id}`,
      run: "cr-7",
      state: "idle",
      process: null,
      now: null,
      ended: null,
      ...over,
    },
    pending: 0,
    group: "running",
    ...more,
  }) as SessionRow;

/** A host whose `coderun.list` answers what `runs` holds now. */
function store(runs: object[]) {
  const calls: string[] = [];
  const host = { runs };
  const names = new RunNames({
    client: {
      call: async (method: string) => {
        calls.push(method);
        return { runs: host.runs };
      },
    },
  } as never);
  let fired = 0;
  names.onDidChange(() => (fired += 1));
  return { names, host, calls, fired: () => fired };
}
const run = (change: object = {}) => ({
  id: "cr-7",
  number: 7,
  title: "Fix CSV import dates",
  verify: null,
  state: "running",
  block: null,
  ...change,
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the Runs that wait for a verify command", () => {
  it("learns it once the agents are at rest, and that it is over once a command is set", async () => {
    const { names, host, calls, fired } = store([run()]);
    const rows = [row(1, { state: "running" }), row(2)];
    names.learn(rows);
    await vi.advanceTimersByTimeAsync(0);
    // While an agent works nothing is asked again.
    names.learn(rows);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(1);

    host.runs = [run({ state: "blocked", block: "needsVerify" })];
    const rest = [row(1), row(2)];
    names.learn(rest);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(names.known.get("cr-7")).toEqual({
      number: 7,
      title: "Fix CSV import dates",
      waits: true,
    });
    expect(fired()).toBe(2);
    names.mark(rest);
    expect(rest.map((r) => r.runWaits)).toEqual([true, true]);

    host.runs = [run({ verify: "npm test", state: "running" })];
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fired()).toBe(3);
    names.mark(rest);
    expect(rest.map((r) => r.runWaits)).toEqual([undefined, undefined]);
    const asked = calls.length;
    names.learn(rest);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toHaveLength(asked);
  });

  it("never asks again for a Run with a verify command, or for one that is over", async () => {
    for (const known of [run({ verify: "npm test" }), run({ state: "cancelled" })]) {
      const { names, calls } = store([known]);
      names.learn([row(1)]);
      await vi.advanceTimersByTimeAsync(0);
      names.learn([row(1)]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(calls).toHaveLength(1);
    }
  });
});

describe("the word of a Run that waits for a verify command", () => {
  it.each([
    ["en" as const, "Needs a verify command"],
    ["ko" as const, "검증 명령 필요"],
  ])(
    "stands on the Run's row of the Sessions view and in the status bar in %s",
    (language, word) => {
      const words = l10n(language);
      const rows = [row(1, {}, { runWaits: true }), row(2, {}, { runWaits: true })];
      const info = new Map([["cr-7", { number: 7, title: "Fix CSV import dates", waits: true }]]);
      const [item] = groupItems(rows, words, NOW, info) as RunItem[];
      expect(item!.label).toContain(word);
      // The agents under it keep their own state.
      expect(item!.members.some((member) => String(member.label).includes(word))).toBe(false);

      const state = { ...windowFixture(), sessions: rows };
      const running = statusEntries(state, true, words, [], { runs: info })[0]!;
      expect(running.text).toContain(words.t("statusbar.running", { count: 2 }));
      expect(String(running.tooltip).split("\n")[0]).toContain(word);
      // The same words as the page of the Run, whose chip says it.
      const page = JSON.parse(
        readFileSync(join(process.cwd(), `extension/webview/l10n/run.${language}.json`), "utf8"),
      ) as Record<string, string>;
      expect(page["run.chip.needsVerify"]).toBe(word);
    },
  );

  it("counts as running in every count, by the one rule", () => {
    const rows = [row(1, {}, { runWaits: true }), row(2)];
    expect(liveCount(rows)).toBe(1);
    expect(groupCounts(rows)).toMatchObject({ running: 1, idle: 1 });
    const state = { ...windowFixture(), sessions: rows };
    expect(statusEntries(state, true, l10n("en"))[0]!.text).toContain("1 running");
  });

  it("comes after a request of the session, which the agent itself waits on", () => {
    const asking = row(1, {}, { runWaits: true, pending: 1 });
    expect(stateKey(asking)).toBe("waiting");
    expect(sessionItem(asking, l10n("en"), NOW).label).toContain("Waiting for approval");
  });
});
