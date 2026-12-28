import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRequest, AppState } from "../../shared/app.ts";
import type { Ask } from "../host/work.ts";
import { NOTHING, type Notice } from "./notices.ts";
import { Watch } from "./watch.ts";

const CALL = "claude-code/one";
const project = (id: string) => ({ id, name: "name of " + id, root: "/" + id });
const request = (id: string, more: Partial<AppRequest> = {}) => ({
  id,
  project: "p",
  agent: "codex",
  state: "open",
  where: "both",
  at: 2,
  title: { code: "test.unknown", args: {}, text: id },
  ...more,
});
const call = { id: CALL, project: "q", origin: "called", agent: "claude-code", called: 0 };

function rig(first: { requests?: unknown[]; projects?: unknown[] } = {}) {
  const told: Notice[] = [];
  const back: number[] = [];
  const shown: (string | null)[][] = [];
  let clicks = 0;
  const watch = new Watch({
    started: 1,
    show: (...what) => shown.push(what),
    forward: () => undefined,
    clicked: () => void clicks++,
    tell(notice) {
      const at = told.push(notice) - 1;
      return () => void back.push(at);
    },
    focused: () => false,
    settings: () => ({ requests: true, finished: true }),
    called: () => undefined,
  });
  const state = {
    seq: 1,
    projects: [project("p"), project("q")],
    calls: [call],
    requests: [] as unknown[],
    ...first,
  };
  /** The host tells what there is now. */
  const news = async (changed: Partial<typeof state> = {}) => {
    Object.assign(state, changed, { seq: state.seq + 1 });
    const ask = (async (_method: string, { project }: { project?: string } = {}) =>
      project ? { plan: null } : { ...state }) as unknown as Ask;
    await watch.take({ seq: state.seq, changed: ["*"], first: state.seq === 2 } as never, ask);
  };
  return {
    watch,
    told,
    back,
    shown,
    news,
    clicks: () => clicks,
    state: state as unknown as AppState,
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the program of a hook", () => {
  it("shows its conversation, unless the person called from another one since", async () => {
    const { watch, shown, news } = rig();
    const other = { ...call, id: "codex/two", project: "p", agent: "codex", called: 3 };
    await news({ calls: [{ ...call, called: 2 }, other] });
    expect(shown).toEqual([["p", "codex/two", null]]);
    expect(watch.want({ id: CALL, at: 2 })).toBe(false);
    expect(shown).toHaveLength(1);
    expect(watch.want({ id: CALL, at: 4 })).toBe(true);
    expect(shown.at(-1)).toEqual(["q", CALL, null]);
  });
});

describe("a click on a notification", () => {
  it("opens the first of its requests that still waits, in its project", async () => {
    const { watch, told, shown, news, clicks } = rig();
    await news();
    await news({ requests: [request("a"), request("b", { project: "q" })] });
    vi.advanceTimersByTime(2_000);
    const about = told[0]?.about ?? NOTHING;
    expect(about.requests).toEqual(["a", "b"]);
    watch.opened(about);
    expect(clicks()).toBe(1);
    await news({ requests: [request("a", { state: "ended" }), request("b", { project: "q" })] });
    watch.opened(about);
    await news({ requests: [] });
    watch.opened(about);
    expect(shown).toEqual([
      ["p", null, "a"],
      ["q", null, "b"],
      ["p", null, null],
    ]);
  });

  it("that started the program waits until the host has told what still waits", async () => {
    const { watch, shown, news, clicks } = rig({ requests: [request("b")] });
    watch.opened({ project: "p", call: null, requests: ["a", "b"] });
    expect(clicks()).toBe(1);
    expect(shown).toEqual([]);
    await news();
    await news();
    expect(shown).toEqual([["p", null, "b"]]);
  });

  it("shows the conversation that called", async () => {
    const { watch, told, shown, news } = rig();
    await news();
    watch.refused(CALL);
    expect(told[0]).toMatchObject({ title: "name of q", about: { project: "q", call: CALL } });
    watch.opened(told[0]?.about ?? NOTHING);
    // One that LEMON does not know any more.
    watch.opened({ project: "q", call: "codex/gone", requests: [] });
    expect(shown).toEqual([
      ["q", CALL, null],
      ["q", null, null],
    ]);
  });

  it("only brings the window when the project is gone, or when there is none", async () => {
    const { watch, told, shown, news, clicks } = rig();
    await news();
    watch.refused(null);
    expect(told[0]).toMatchObject({ title: "LEMON", about: NOTHING });
    watch.opened(NOTHING);
    watch.opened({ project: "gone", call: null, requests: ["a"] });
    expect(clicks()).toBe(2);
    expect(shown).toEqual([]);
  });
});

describe("the notification of a request", () => {
  it("is taken back when the request was answered", async () => {
    const { told, back, news } = rig();
    await news();
    await news({ requests: [request("a")] });
    vi.advanceTimersByTime(2_000);
    expect(told).toHaveLength(1);
    await news();
    expect(back).toEqual([]);
    await news({ requests: [request("a", { state: "ended" })] });
    expect(back).toEqual([0]);
  });
});
