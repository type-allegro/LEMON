// What the tests of the parts share: a host that answers when the test says so, and what git may say.
import { act, cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import type { Branch, Branches, BranchPreview, GitLook, GitStatus } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import { PRESS_MS, useDecisions } from "../state/decide.ts";
import { forgetLoaded } from "../state/loaded.ts";
import { useShell } from "../state/shell.ts";
import { fakeBridge, type Asked, type FakeBridge } from "../state/testing.ts";

/** The next press is no second one of a double click. */
export const later = () => vi.advanceTimersByTime(PRESS_MS + 1);

/** Refusals with a code, by their text. The fake bridge gives a refusal its text alone. */
const codes = new Map<string, Coded>();
function withCodes(bridge: FakeBridge): FakeBridge {
  const { call } = bridge;
  bridge.call = async (method, params, options) => {
    const reply = await call(method, params, options);
    const why = reply.ok ? undefined : codes.get(reply.error.message);
    if (reply.ok || !why) return reply;
    return { ok: false, error: { ...reply.error, code: why.code, args: why.args } };
  };
  return bridge;
}

/** The host of a test file. Its clock stands still but for `later`. */
export function useHost() {
  const at = { bridge: fakeBridge() };
  // One clock for the whole file: the store remembers the last press from one test to the next.
  beforeAll(() => vi.useFakeTimers({ toFake: ["performance"] }));
  afterAll(() => vi.useRealTimers());
  beforeEach(() => {
    later();
    at.bridge = withCodes(fakeBridge());
    window.lemonade = at.bridge;
    useShell.setState({ host: { state: "ready", version: "1" } });
    useDecisions.setState({}, true);
  });
  afterEach(() => {
    cleanup();
    forgetLoaded();
  });
  const last = (method: string): Asked => {
    const found = at.bridge.asked.findLast((asked) => asked.method === method);
    if (!found) throw new Error(`Nobody asked for ${method}`);
    return found;
  };
  return {
    get bridge(): FakeBridge {
      return at.bridge;
    },
    /** What went to a method, from the first to the last, without the change it goes under. */
    sent: (method: string) =>
      at.bridge.asked
        .filter((asked) => asked.method === method)
        .map(({ params: { change: _change, ...rest } }) => rest),
    changes: (method: string) =>
      at.bridge.asked.filter((asked) => asked.method === method).map(({ params }) => params.change),
    /** Answers the last question to a method. Data crosses the real bridge as a copy. */
    answer: (method: string, result: unknown) =>
      act(() => last(method).answer(structuredClone(result))),
    /** Answers every question to a method: two parts of a place ask about different files. */
    answerAll: (method: string, result: unknown) =>
      act(async () => {
        const all = at.bridge.asked.filter((asked) => asked.method === method);
        for (const asked of all) asked.answer(structuredClone(result));
      }),
    refuse: (method: string, message: string, kind = "invalid") =>
      act(() => last(method).refuse(kind, message)),
    /** Refuses as the host does, with a code and what it is about. */
    stop: (method: string, code: string, args: Coded["args"] = {}) => {
      const text = `${code} ${JSON.stringify(args)}`;
      codes.set(text, { code, args, text });
      return act(() => last(method).refuse("conflict", text));
    },
  };
}

export const status = (change: Partial<GitStatus> = {}): GitStatus => ({
  ...{ repository: "ready", branch: "main", target: null },
  refused: { commit: null, push: null },
  ...{ name: "One", email: "one@example.com", files: [], more: 0 },
  ...change,
});

export const look = (change: Partial<GitLook> = {}): GitLook => ({
  ...{ repository: "none", files: 1210, bytes: 9_000_000, most: 50_000 },
  folders: [
    { name: "node_modules", files: 1100, bytes: 8_000_000 },
    { name: "dist", files: 60, bytes: 700_000 },
  ],
  ...{ secrets: [".env", "api/key.pem"], name: "One", email: "one@example.com" },
  ...change,
});

export const branch = (name: string, change: Partial<Branch> = {}): Branch => ({
  ...{ name, remote: null, commit: `c-${name}`, title: `Work of ${name}`, at: 0 },
  ...{ ahead: 3, behind: 0, worktree: null },
  ...change,
});
export const branches = (all: Branch[], change: Partial<Branches> = {}): Branches => ({
  ...{ into: "main", branches: all, more: 0, fetched: null },
  refused: { apply: null, fetch: null },
  ...change,
});
export const preview = (name: string, change: Partial<BranchPreview> = {}): BranchPreview => ({
  ...{ branch: name, into: "main", digest: `d-${name}`, how: "forward" },
  commits: [{ commit: "c1", title: "Sort by date", author: "One", at: 0 }],
  files: [{ path: "src/a.ts", status: "modified", added: 4, removed: 1 }],
  ...{ moreCommits: 0, moreFiles: 0, conflicts: [], refused: null },
  ...change,
});
