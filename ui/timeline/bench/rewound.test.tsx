// @vitest-environment jsdom
// Going back in one of several folders (docs/canvas-timeline.md section 15.5): who is asked what an undo
// would do, what goes to the host of a paired computer and what comes of it, and how the lists of the
// folders share the height of the column.
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { build } from "../../pro/timeline/calc/index.ts";
import { made } from "../../scene/testing.ts";
import { PRESS_MS } from "../../state/decide.ts";
import { keyOf, placeAt } from "../../state/far.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { project, state, type Asked } from "../../state/testing.ts";
import { NAS, openPaired, REPO, there, type Paired } from "../../where/testing.ts";
import { useTimeline } from "../state.ts";
import { linesIn, lostSince, There, useUndo, type ThereProps } from "./Rewound.tsx";

describe("the lines of the lists", () => {
  /** So high are these many lines. */
  const lines = (count: number) => count * 25;

  it("are as many as there is to say, where the column has the room", () => {
    expect(linesIn(lines(20), [5, 2])).toEqual({ lines: [5, 2], isTight: false });
  });

  it("are given in turns, and a short list is whole before a long one has more", () => {
    expect(linesIn(lines(5), [9, 9]).lines).toEqual([3, 2]);
    expect(linesIn(lines(6), [9, 2]).lines).toEqual([4, 2]);
    expect(linesIn(lines(7), [9, 1, 2]).lines).toEqual([4, 1, 2]);
  });

  it("give way before the buttons do: the rest is tight where a list would have less than two", () => {
    expect(linesIn(lines(4), [5, 2]).isTight).toBe(false);
    expect(linesIn(lines(4) - 1, [5, 2])).toEqual({ lines: [5, 2], isTight: true });
    // One with a single line to say needs no second one.
    expect(linesIn(lines(3), [5, 1]).isTight).toBe(false);
  });

  it("are one at least, however low the column is", () => {
    expect(linesIn(-400, [5, 2, 3])).toEqual({ lines: [1, 1, 1], isTight: true });
  });
});

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
/** The moment, and the project of the paired computer as this window names it. */
const AT = NOW - 60_000.5;
const FOLDER = there("far-one");
const SCOPE = { since: Math.floor(AT) + 1 };
const FILE = { path: "a.ts", tree: "", revertable: true };
const UNDO = { id: "undo-9", digest: "d-9", ok: true, files: [], refusal: null, pause: null };
const LOST = [{ id: "a", who: "codex", name: "Read the dates", at: NOW - 30_000 }] as const;
const TARGET = { kind: "files", scope: SCOPE, paths: ["a.ts"], tree: "" };

let window: Paired;
// One clock for the whole file: the store remembers the last press from one test to the next.
beforeAll(() =>
  vi.useFakeTimers({
    now: NOW,
    toFake: ["performance", "Date", "setTimeout", "clearTimeout"],
  }),
);
afterAll(() => vi.useRealTimers());
beforeEach(async () => {
  setLanguage("en");
  Element.prototype.scrollIntoView = () => {};
  useTimeline.setState(useTimeline.getInitialState(), true);
  useRecorded.setState(useRecorded.getInitialState(), true);
  window = await openPaired();
});
afterEach(() => {
  cleanup();
  window.stop();
  forgetLoaded();
});

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
const all = (method: string) => window.bridge.asked.filter((one) => one.method === method);
/** What went to a method, and to which computer. Without the change it goes under. */
const sent = (method: string) =>
  all(method).map(({ computer, params: { change: _change, ...params } }) => [computer, params]);
const last = (method: string): Asked => all(method).at(-1)!;
const answer = (method: string, result: unknown) => act(() => last(method).answer(result));
/** The line has rested at the moment, and the host has said what an undo would do. */
async function rest(undo: object = UNDO): Promise<void> {
  await wait(400);
  await answer("changes.list", { files: [FILE], groups: [], totals: {} });
  await answer("revert.preview", undo);
}
const news = (seq: number) =>
  act(async () => {
    window.bridge.send({ type: "farNews", computer: NAS.ref, seq });
    const asked = window.bridge.asked.findLast(({ method }) => method === "app.state")!;
    await asked.answer(state(seq, { projects: [project("far-one", { repo: REPO })] }));
  });

describe("what an undo of everything since would do", () => {
  it("is asked of the computer that has the folder, by its own name for it", async () => {
    const { result } = renderHook(() => useUndo(FOLDER, AT, true));
    expect(all("changes.list")).toEqual([]);
    await rest();
    expect(sent("changes.list")).toEqual([[NAS.ref, { workspace: "far-one", scope: SCOPE }]]);
    expect(sent("revert.preview")).toEqual([[NAS.ref, { workspace: "far-one", target: TARGET }]]);
    expect(result.current).toMatchObject({ ready: true, undo: UNDO, place: { name: "nas" } });
  });

  it("is asked of this computer for the folder here, and of nobody where nothing is lost", async () => {
    const own = renderHook(() => useUndo("one", AT, true));
    await rest();
    expect(sent("changes.list")).toEqual([[null, { workspace: "one", scope: SCOPE }]]);
    expect(own.result.current).toMatchObject({ undo: UNDO, place: null });
    own.unmount();
    renderHook(() => useUndo(FOLDER, AT, false));
    await wait(400);
    expect(all("changes.list")).toHaveLength(1);
  });

  it("stays while the computer is away, and is asked again when it is back", async () => {
    const { result } = renderHook(() => useUndo(FOLDER, AT, true));
    await rest({ ...UNDO, pause: { sessions: [1, 2] } });
    await window.leave();
    expect(result.current).toMatchObject({ ready: false, paused: 2, undo: { id: "undo-9" } });
    expect(result.current.whyOf({ busy: false, refused: null })).toBeNull();
    expect(all("changes.list")).toHaveLength(1);
    await window.leave(false);
    expect(result.current.ready).toBe(true);
    expect(sent("changes.list")).toHaveLength(2);
  });

  it("goes with the host of this computer for the folder here", async () => {
    const { result } = renderHook(() => useUndo("one", AT, true));
    await rest();
    await act(async () => window.bridge.host("away"));
    expect(result.current).toMatchObject({ ready: false, undo: null });
  });

  it("makes a branch of the same files there, and says what came of the last press alone", async () => {
    const { result } = renderHook(() => useUndo(FOLDER, AT, true));
    await rest();
    const back = { busy: false, refused: "The disk is full." };
    expect(result.current.whyOf(back)).toBe("The disk is full.");
    await wait(PRESS_MS + 1);
    act(() => void result.current.makeBranch());
    expect(sent("branch.at")).toEqual([
      [NAS.ref, { project: "far-one", preview: "undo-9", digest: "d-9" }],
    ]);
    expect(result.current.whyOf(back)).toBeNull();
    await act(() => last("branch.at").refuse("stale", "It changed since."));
    expect(result.current.whyOf(back)).toBe("It changed since.");
    // The next press goes out with what an undo would do by then.
    expect(all("revert.preview")).toHaveLength(2);
    act(() => result.current.leaveBranch());
    expect(result.current.whyOf(back)).toBe("The disk is full.");
  });
});

describe("the part of a paired computer", () => {
  const props: ThereProps = {
    ...{ folder: FOLDER, at: AT, lost: LOST, most: 3, isShort: true, tell: () => {} },
  };
  const go = () => screen.getByRole("button", { name: "Go back to here on nas" });
  const branch = () => screen.getByRole("button", { name: "New branch from here on nas" });
  const said = () => screen.getByRole("group", { name: "Going back on nas" }).textContent;

  it("undoes in the folder there, once, and the window stays at its moment", async () => {
    useTimeline.setState({ at: AT });
    const { rerender } = render(<There {...props} />);
    await rest();
    await wait(PRESS_MS + 1);
    act(() => go().click());
    act(() => go().click());
    expect(sent("revert.apply")).toEqual([
      [NAS.ref, { workspace: "far-one", preview: "undo-9", digest: "d-9", retire: [] }],
    ]);
    await answer("revert.apply", { revert: "r", files: ["a.ts"], session: 1, episode: 2 });
    expect(useTimeline.getState().at).toBe(AT);
    // The column leaves out what went back (`lostSince`), and the part says so in its place.
    rerender(<There {...props} lost={[]} />);
    expect(said()).toContain("Went back to 14:29 on nas");
    expect(said()).not.toContain("Read the dates");
    expect((go() as HTMLButtonElement).disabled).toBe(true);
    expect((branch() as HTMLButtonElement).disabled).toBe(true);
  });

  it("says a refusal of its host, and presses again with what an undo would do by then", async () => {
    render(<There {...props} />);
    await rest();
    await wait(PRESS_MS + 1);
    act(() => go().click());
    await act(() => last("revert.apply").refuse("stale", "It changed since."));
    expect(screen.getByRole("status").textContent).toBe("It changed since.");
    expect(all("revert.preview")).toHaveLength(2);
    await answer("revert.preview", { ...UNDO, id: "undo-10", digest: "d-10" });
    await wait(PRESS_MS + 1);
    act(() => go().click());
    expect(last("revert.apply").params).toMatchObject({ preview: "undo-10", digest: "d-10" });
  });

  it("tells the column how high it is besides its list", async () => {
    const tell = vi.fn();
    render(<There {...props} tell={tell} />);
    await rest({ ...UNDO, pause: { sessions: [1] } });
    expect(tell.mock.calls[0]).toEqual([FOLDER, 0]);
    const [, paused] = tell.mock.calls.at(-1)!;
    expect(paused).toBeGreaterThan(0);
    await window.leave();
    expect(tell.mock.calls.at(-1)![1]).toBe(2 * paused);
  });

  it("asks again at the news of its computer", async () => {
    render(<There {...props} />);
    await rest();
    await news(8);
    expect(all("changes.list")).toHaveLength(2);
    expect(sent("changes.list")[1]![0]).toBe(NAS.ref);
  });
});

it("a file that is saved there after its files went back is lost again", () => {
  const place = placeAt(NAS.ref, "far-one");
  const saved = (id: number, until: number) =>
    made(keyOf(place, id), "edit", until, { ok: true, step: null, files: ["a.ts"] });
  const { events } = build([saved(1, AT + 1000), saved(2, AT + 5000)], null, []);
  const [, group] = lostSince(events, [], AT);
  expect(group).toMatchObject({ folder: FOLDER, saved: AT + 5000 });
  const went = { [FOLDER]: group!.saved };
  expect(lostSince(events, [], AT, went)[1]!.lost).toEqual([]);
  expect(lostSince([...events, saved(3, AT + 9000)], [], AT, went)[1]!.lost).toHaveLength(1);
});
