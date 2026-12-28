// The first stretch of the timeline (docs/desktop.md section 12.5): it has room for everything that
// happened and grows by itself, until the person zooms or moves.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { useRecorded } from "../data/index.ts";
import { showAt, usePro } from "../state.ts";
import { build } from "./calc/index.ts";
import { MINUTE, NOON, made } from "./calc/madeEvents.ts";
import { goLive, makeRoom, pan, setWidth, useStage, zoom, zoomPartTo } from "./stage.ts";

const WIDTH = 1204;
/** How many minutes the width holds. */
const held = () => {
  const { width, perPx } = useStage.getState().scale!;
  return Math.round((width * perPx) / MINUTE);
};
/** The events of the project, the first one so many minutes after noon. */
const happened = (first: number, from: number | null = null) =>
  useRecorded.setState({
    ...{ project: "p", state: "ready", from },
    model: build([made(1, "read", NOON + first * MINUTE)], null, []),
  });
/** Time goes by, and the tracks are drawn again. */
const wait = (minutes: number) => {
  vi.advanceTimersByTime(minutes * MINUTE);
  makeRoom();
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  useShell.setState({ host: { state: "ready", version: "1" } } as never);
  useStage.setState(useStage.getInitialState(), true);
  usePro.setState(usePro.getInitialState(), true);
  useRecorded.setState(useRecorded.getInitialState(), true);
  // Another project is on screen: nobody has touched anything.
  useView.setState({ project: null });
  useView.setState({ project: "p" });
  setWidth(WIDTH, false);
});
afterEach(() => vi.useRealTimers());

it("a project without events has the scale of the drafts", () => {
  makeRoom();
  expect(held()).toBe(46);
});

it("a conversation that just began has its room, which grows by itself", () => {
  happened(0);
  makeRoom();
  expect(held()).toBe(5);
  wait(4);
  expect(held()).toBe(5);
  wait(1);
  expect(held()).toBe(10);
  wait(5);
  expect(held()).toBe(20);
  wait(10);
  expect(held()).toBe(46);
});

it("a day that began earlier has the scale of the drafts, also while its first event is on its way", () => {
  happened(-300);
  makeRoom();
  expect(held()).toBe(46);
  happened(0, NOON);
  makeRoom();
  expect(held()).toBe(46);
});

it.each([
  ["zooms with the wheel", () => zoom(2)],
  ["zooms with the slider", () => zoomPartTo(0.5)],
  ["moves the picture", () => pan(100)],
])("a person who %s is not disturbed, also back at now", (_, act) => {
  happened(0);
  makeRoom();
  act();
  const mine = held();
  wait(30);
  expect(held()).toBe(mine);
  goLive();
  wait(30);
  expect(held()).toBe(mine);
});

it("a person who looks at an earlier time is not disturbed, and back at now there is room", () => {
  happened(0);
  makeRoom();
  wait(4);
  showAt(NOON + MINUTE);
  const { from } = useStage.getState().scale!;
  wait(6);
  expect([held(), useStage.getState().scale!.from]).toEqual([5, from]);
  goLive();
  makeRoom();
  expect(held()).toBe(20);
});

it("another project begins anew, and another width holds as many minutes", () => {
  happened(0);
  zoom(3);
  useView.setState({ project: "q" });
  makeRoom();
  expect(held()).toBe(5);
  setWidth(800, false);
  makeRoom();
  expect(held()).toBe(5);
});
