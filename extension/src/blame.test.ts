import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Doc {
  uri: { scheme: string; fsPath: string; toString(): string };
  version: number;
  isClosed: boolean;
  getText(): string;
}

const ui = vi.hoisted(() => ({
  docs: [] as unknown[],
  shown: [] as unknown[],
  on: new Map<string, (value: never) => unknown>(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const event = (name: string) => (listener: (value: never) => unknown) => {
    ui.on.set(name, listener);
    return { dispose: () => ui.on.delete(name) };
  };
  return {
    ...actual,
    window: {
      get visibleTextEditors() {
        return ui.shown.map((document) => ({ document }));
      },
      onDidChangeActiveTextEditor: event("active"),
      onDidChangeVisibleTextEditors: event("visible"),
    },
    workspace: {
      get textDocuments() {
        return ui.docs;
      },
      onDidOpenTextDocument: event("open"),
      onDidSaveTextDocument: event("save"),
      onDidChangeTextDocument: event("change"),
      onDidCloseTextDocument: event("close"),
    },
  };
});

import { blameRange } from "../test/fixtures";
import { BlameManager, DEBOUNCE_MS, MIN_INTERVAL_MS, requestDelay } from "./blame";
import { isEventRange } from "./codelens";
import type { LemonService } from "./service";

describe("blame request timing", () => {
  it("debounces edits by 400 ms", () => {
    expect(DEBOUNCE_MS).toBe(400);
    expect(requestDelay(DEBOUNCE_MS, undefined, 10_000)).toBe(400);
    expect(requestDelay(0, undefined, 10_000)).toBe(0);
  });

  it("asks at most once per second per file", () => {
    expect(MIN_INTERVAL_MS).toBe(1000);
    // last request 100 ms ago: wait the rest of the second
    expect(requestDelay(0, 9_900, 10_000)).toBe(900);
    // the debounce is longer than what is left of the second
    expect(requestDelay(400, 9_800, 10_000)).toBe(800);
    expect(requestDelay(400, 9_000, 10_000)).toBe(400);
    expect(requestDelay(0, 8_000, 10_000)).toBe(0);
  });
});

describe("blame ranges (sections 13.8, 18 and 22.2)", () => {
  it("are attributed when an event, its session, its actor and its time are there", () => {
    // The episode of the range is the event's episode, never its session.
    const range = blameRange({ event: 7, session: 2, episode: 9, actor: "codex", at: 9 });
    expect(isEventRange(range)).toBe(true);
    expect([range.session, range.episode]).toEqual([2, 9]);
    // An event before its session's first instruction has no episode and is attributed all the
    // same.
    expect(isEventRange(blameRange({ episode: null }))).toBe(true);
  });

  it("take lines changed outside LEMON's view as they come: no event, session, actor or time", () => {
    const reason = { code: "confidence.unattributed.outside", args: {}, text: "" };
    const outside = blameRange({
      start: 4,
      end: 4,
      event: null,
      session: null,
      episode: null,
      actor: null,
      at: null,
      exact: false,
      confidence: { level: "unattributed", percent: null, reason },
      unattributed: true,
    });
    expect(isEventRange(outside)).toBe(false);
    for (const missing of ["event", "session", "actor", "at"] as const) {
      expect(isEventRange(blameRange({ [missing]: null }))).toBe(false);
    }
  });
});

describe("blame of a file nobody sees (section 6.9)", () => {
  /** What the host says of the file now, and how it was asked. */
  let known: ReturnType<typeof blameRange>[];
  let asked: string[];
  let answer: (() => void) | null;
  let hold: boolean;
  let events: { seq: number }[];
  let news: () => void;
  let blame: BlameManager;

  const file = (path: string): Doc => ({
    uri: { scheme: "file", fsPath: path, toString: () => `file://${path}` },
    version: 1,
    isClosed: false,
    getText: () => "one\ntwo\n",
  });
  const show = (...docs: Doc[]) => {
    ui.shown = docs;
    ui.on.get("active")?.((docs[0] && { document: docs[0] }) as never);
    ui.on.get("visible")?.(docs.map((document) => ({ document })) as never);
  };
  /** The journal has a new event, as the window learns of it. */
  const recorded = (seq: number) => {
    events.push({ seq });
    news();
  };
  const lines = (doc: Doc) => blame.get(doc as never)?.ranges.map(({ start, end }) => [start, end]);

  beforeEach(() => {
    vi.useFakeTimers();
    known = [];
    asked = [];
    answer = null;
    hold = false;
    events = [{ seq: 1 }];
    ui.docs = [];
    ui.shown = [];
    const folder = { path: "/w", uri: { toString: () => "file:///w" } };
    const state = { folder, events, workspace: { id: "w" }, tree: "", root: "/w" };
    const service = {
      log: { line: () => undefined },
      onDidChange: (listener: () => void) => {
        news = listener;
        return { dispose: () => undefined };
      },
      stateFor: () => state,
      stateList: () => [state],
      journal: {
        call: async (_method: string, { path }: { path: string }) => {
          asked.push(path);
          const ranges = [...known];
          if (hold) await new Promise<void>((done) => (answer = done));
          return { ranges, known: ranges.length > 0 };
        },
      },
    };
    blame = new BlameManager(service as unknown as LemonService);
    // The first news is the connection itself.
    news();
  });
  afterEach(() => {
    blame.dispose();
    vi.useRealTimers();
  });

  /** Opens a file that is not shown, as an agent's editor does before it changes it. */
  async function openBehind(path: string): Promise<Doc> {
    const doc = file(path);
    ui.docs.push(doc);
    ui.on.get("open")!(doc as never);
    await vi.advanceTimersByTimeAsync(10);
    return doc;
  }

  it("is asked for again when the file shows, once an edit was recorded meanwhile", async () => {
    const doc = await openBehind("/w/a.ts");
    expect(asked).toHaveLength(1);
    expect(lines(doc)).toEqual([]);
    // The agent's edit is recorded while another tab is in front.
    known = [blameRange({ start: 2, end: 2 })];
    recorded(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked, "nothing is asked of a file nobody sees").toHaveLength(1);
    show(doc);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lines(doc)).toEqual([[2, 2]]);
    // Shown again with nothing new, it keeps its answer.
    show();
    show(doc);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(2);
  });

  it("is asked for again when the edit was recorded while the host answered", async () => {
    hold = true;
    const doc = await openBehind("/w/a.ts");
    known = [blameRange({ start: 1, end: 1 })];
    recorded(2);
    hold = false;
    answer!();
    await vi.advanceTimersByTimeAsync(0);
    show(doc);
    await vi.advanceTimersByTimeAsync(2000);
    expect(lines(doc)).toEqual([[1, 1]]);
    expect(asked).toHaveLength(2);
  });

  it("stays while the window hears of nothing new in the journal", async () => {
    const doc = await openBehind("/w/a.ts");
    news();
    show(doc);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveLength(1);
  });
});
