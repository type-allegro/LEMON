// @vitest-environment jsdom
// Only what changed is drawn again (docs/desktop.md section 14.10): the drawings of each request are
// counted by the time it shows, which each has of its own.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AppRequest } from "../../../shared/app.ts";
import { share } from "../../state/share.ts";
import { useData } from "../../state/data.ts";
import { useView } from "../../state/view.ts";

const drawn = vi.hoisted(() => new Map<number, number>());
vi.mock("../../base/index.ts", async (load) => ({
  ...(await load<typeof import("../../base/index.ts")>()),
  Elapsed: ({ since }: { since: number }) => {
    drawn.set(since, (drawn.get(since) ?? 0) + 1);
    return null;
  },
}));
const { Requests } = await import("./index.tsx");

const request = (at: number): AppRequest => ({
  id: `r-${at}`,
  kind: "tool",
  via: "approval",
  project: "p",
  call: null,
  session: 1,
  agent: "codex",
  subagent: null,
  step: null,
  title: { code: "x", args: {}, text: `Request ${at}` },
  at,
  where: "both",
  can: ["allow", "deny"],
  offers: [],
  detail: {
    kind: "tool",
    what: "command",
    name: "Bash",
    command: "npm test",
    cwd: null,
    files: [],
    diff: null,
    input: null,
    reason: null,
    connects: null,
    changes: null,
    undo: null,
    risk: [],
    rule: null,
  },
  state: "open",
  ended: null,
});

function List() {
  return <Requests requests={useData((data) => data.requests)} size="lite" />;
}
/** The host always tells everything anew; the store keeps what is equal. */
const tell = (requests: AppRequest[]) =>
  act(() =>
    useData.setState((data) => ({
      state: "ready",
      requests: share(data.requests, structuredClone(requests)),
    })),
  );
/** What is drawn while something happens. */
const during = (run: () => void) => {
  drawn.clear();
  run();
  return Object.fromEntries(drawn);
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  tell([request(1), request(2), request(3)]);
  render(<List />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renamed = (at: number): AppRequest => ({
  ...request(at),
  title: { code: "x", args: {}, text: "Another title" },
});

test("the same answer of the host draws nothing", () => {
  expect(during(() => tell([request(1), request(2), request(3)]))).toEqual({});
});

test("one changed row draws that row", () => {
  expect(during(() => tell([request(1), request(2), renamed(3)]))).toEqual({ 3: 1 });
});

test("a change of the open card draws that card", () => {
  expect(during(() => tell([renamed(1), request(2), request(3)]))).toEqual({ 1: 1 });
});

test("a new request draws its row", () => {
  expect(during(() => tell([1, 2, 3, 4].map(request)))).toEqual({ 4: 1 });
});

test("typing draws no row", () => {
  act(() => useView.getState().type("denying:r-1", "yes"));
  const letters = during(() => act(() => useView.getState().type("reason:r-1", "N")));
  expect(letters[2]).toBeUndefined();
  expect(letters[3]).toBeUndefined();
});
