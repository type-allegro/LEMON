// The events of paired computers in the one model of the project on screen: each with keys for what it
// names, in one order of time with those of this computer (docs/canvas-timeline.md section 15.2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppEvent, AppState } from "../../../shared/app.ts";
import type { Computer } from "../../../shared/bridge.ts";
import { useData } from "../../state/data.ts";
import { keyOf, placeAt, useFar } from "../../state/far.ts";
import { call, computer, project, settle, state } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { MINUTE, NOON } from "../timeline/calc/madeEvents.ts";
import { eventHere } from "./far.ts";
import { readBack, startRecorded, useRecorded } from "./recorded.ts";
import { happened, openWindow, page, type Window } from "./testing.ts";

const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const REPO = "a".repeat(40);
const OTHER = "b".repeat(40);
const DAY = 24 * 60;

let shown: Window;
afterEach(() => shown.stop());

const recorded = () => useRecorded.getState();
const at = (one: Computer, project = "far-one") => placeAt(one.ref, project);
/** The key of an event of a paired computer. */
const far = (one: Computer, id: number, project?: string) => keyOf(at(one, project), id);
const ids = () => recorded().model.events.map(({ id }) => id);

const tell = async (...computers: Computer[]) => {
  shown.bridge.send({ type: "computers", computers, offer: null, self: SELF });
  await settle();
};
/** The questions for the events, of this computer or of a paired one. */
const askedOf = (one: Computer | null) =>
  shown
    .asked("app.events")
    .filter(({ computer }) => computer === (one?.ref ?? null))
    .map(({ params }) => params);
const openOf = (one: Computer, method = "app.events") =>
  shown.bridge.open().filter((asked) => asked.computer === one.ref && asked.method === method);
const only = (one: Computer, method?: string) => {
  const [asked, ...more] = openOf(one, method);
  if (!asked || more.length > 0)
    throw new Error(`${more.length + (asked ? 1 : 0)} questions wait for ${one.name}`);
  return asked;
};
const answer = (one: Computer, seq: number, events: AppEvent[], more = false) =>
  only(one).answer(page(seq, events, more));

/** What a computer has: the same repository in a folder of its own, and one this computer has not. */
const there = (seq: number, change: Partial<AppState> = {}) =>
  state(seq, {
    projects: [project("far-one", { repo: REPO }), project("else", { repo: OTHER })],
    calls: [call("codex/2", { project: "far-one" })],
    ...change,
  });
/** A computer has news up to `seq`, and what it has now is read. */
async function news(one: Computer, seq: number, change?: Partial<AppState>): Promise<void> {
  shown.bridge.send({ type: "farNews", computer: one.ref, seq });
  await settle();
  while (openOf(one, "app.state").length > 0)
    await only(one, "app.state").answer(there(seq, change));
}

/** What this computer has. */
const FIRST: Partial<AppState> = {
  projects: [project("one", { repo: REPO }), project("two")],
  calls: [call("codex/1")],
};
beforeEach(async () => {
  shown = await openWindow(["recorded"], FIRST);
  await shown.answer("app.events", page(5, [happened(1, "read", 100, { call: "codex/1" })]));
});

describe("an event of a paired computer", () => {
  it("has keys for everything it names, and keeps its step", async () => {
    await tell(NAS);
    const event = happened(7, "merge", 60, {
      ...{ call: "codex/2", calls: ["codex/2", "claude-code/3"], prompt: 4, step: "a" },
    });
    expect(eventHere(at(NAS), event)).toEqual({
      ...event,
      id: far(NAS, 7),
      call: `codex/2@${NAS.ref}`,
      calls: [`codex/2@${NAS.ref}`, `claude-code/3@${NAS.ref}`],
      prompt: far(NAS, 4),
      step: "a",
    });
  });

  it("names nothing where its host named nothing", async () => {
    await tell(NAS);
    const event = happened(7, "edit", 60, { call: null, prompt: null });
    expect(eventHere(at(NAS), event)).toEqual({ ...event, id: far(NAS, 7) });
    expect(eventHere(at(NAS), event)).not.toHaveProperty("calls");
  });
});

describe("the events of the paired computers", () => {
  it("are asked of each one that has the repository, by the project there", async () => {
    await tell(NAS, STUDIO);
    expect(shown.bridge.open()).toEqual([]);
    await news(NAS, 7);
    expect(askedOf(NAS)).toEqual([{ project: "far-one", limit: 1000 }]);
    await news(STUDIO, 4, { projects: [project("else", { repo: OTHER })], calls: [] });
    expect(askedOf(STUDIO)).toEqual([]);
    expect(askedOf(null)).toHaveLength(1);
  });

  it("stand in one order of time, and the same IDs stay apart", async () => {
    await tell(NAS, STUDIO);
    await news(NAS, 7);
    await news(STUDIO, 4);
    await answer(NAS, 7, [happened(1, "read", 90), happened(2, "edit", 110)]);
    await answer(STUDIO, 4, [happened(1, "read", 95), happened(2, "edit", 100)]);
    expect(ids()).toEqual([far(NAS, 1), far(STUDIO, 1), 1, far(STUDIO, 2), far(NAS, 2)]);
    expect(new Set(ids()).size).toBe(5);
    expect(recorded().model.tracks.flatMap(({ lanes }) => lanes)).not.toEqual([]);
  });

  it("are read back to the start of the day, as those of this computer are", async () => {
    await tell(NAS);
    await news(NAS, 7);
    await answer(NAS, 7, [happened(8, "read", 60)], true);
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", before: 8, limit: 5000 });
    expect(recorded()).toMatchObject({ from: NOON + 60 * MINUTE, reading: true });
    await answer(NAS, 7, [happened(3, "read", -800)], true);
    expect(askedOf(NAS)).toHaveLength(2);
    expect(recorded()).toMatchObject({ from: NOON - 800 * MINUTE, reading: false });
  });

  it("are read further back when the person goes there, and nothing else is asked", async () => {
    await tell(NAS);
    await news(NAS, 7);
    await answer(NAS, 7, [happened(8, "read", -800)], true);
    readBack(NOON - 3 * DAY * MINUTE);
    await settle();
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", before: 8, limit: 5000 });
    await answer(NAS, 7, [happened(2, "read", -2 * DAY)], false);
    expect(recorded().from).toBeNull();
    expect(ids()).toEqual([far(NAS, 2), far(NAS, 8), 1]);
    // This computer has nothing older.
    expect(askedOf(null)).toHaveLength(1);
  });

  it("are asked for at the news of their computer alone, and one question at a time", async () => {
    await tell(NAS, STUDIO);
    await news(NAS, 7);
    await news(STUDIO, 4);
    await answer(NAS, 7, [happened(1, "read", 90)]);
    await answer(STUDIO, 4, [happened(1, "read", 95)]);
    await news(NAS, 8);
    await news(NAS, 9);
    expect(askedOf(NAS).slice(1)).toEqual([{ project: "far-one", after: 7, limit: 5000 }]);
    await answer(NAS, 8, [happened(2, "edit", 110)]);
    expect(askedOf(NAS)[2]).toEqual({ project: "far-one", after: 8, limit: 5000 });
    await answer(NAS, 9, []);
    await shown.wait(60_000);
    expect(askedOf(NAS)).toHaveLength(3);
    expect(askedOf(STUDIO)).toHaveLength(1);
    expect(askedOf(null)).toHaveLength(1);
  });

  it("come whole after more news than one answer holds", async () => {
    await tell(NAS);
    await news(NAS, 7);
    await answer(NAS, 7, []);
    await news(NAS, 8);
    await answer(NAS, 9, [happened(2, "edit", 110)], true);
    expect(askedOf(NAS)[2]).toEqual({ project: "far-one", after: 9, limit: 5000 });
    await answer(NAS, 9, [happened(3, "edit", 111)]);
    expect(ids()).toEqual([1, far(NAS, 2), far(NAS, 3)]);
    expect(askedOf(NAS)).toHaveLength(3);
  });

  it("do not have this computer asked again, and leave its tracks as they are", async () => {
    await tell(NAS);
    await news(NAS, 7);
    const [own] = recorded().model.tracks;
    const { changed, checked, decided } = recorded();
    const over = { until: NOON + 111 * MINUTE, ok: true };
    await answer(NAS, 7, [
      happened(2, "edit", 110),
      happened(3, "check", 110, over),
      happened(4, "decision", 110),
    ]);
    expect(recorded()).toMatchObject({ changed, checked, decided });
    expect(recorded().model.tracks).toContain(own);
    const { model } = recorded();
    await news(NAS, 8);
    await answer(NAS, 8, [happened(2, "edit", 110)]);
    // It said what is known.
    expect(recorded().model).toBe(model);
  });

  it("are those of both folders there that have the repository, one after the other", async () => {
    const projects = [project("far-one", { repo: REPO }), project("far-two", { repo: REPO })];
    await tell(NAS);
    await news(NAS, 7, { projects });
    await answer(NAS, 7, [happened(1, "read", 90)]);
    expect(askedOf(NAS)).toEqual([
      { project: "far-one", limit: 1000 },
      { project: "far-two", limit: 1000 },
    ]);
    await answer(NAS, 7, [happened(1, "read", 91)]);
    expect(ids()).toEqual([far(NAS, 1), far(NAS, 1, "far-two"), 1]);
  });

  it("belong to the project on screen", async () => {
    await tell(NAS);
    await news(NAS, 7);
    const late = only(NAS);
    useView.getState().showProject("two");
    await settle();
    await late.answer(page(7, [happened(1, "read", 90)]));
    expect(ids()).toEqual([]);
    expect(askedOf(NAS)).toHaveLength(1);
  });

  it("are asked for while a screen shows them, and are kept when it is left", async () => {
    shown.stop();
    shown = await openWindow([], FIRST);
    await tell(NAS);
    await news(NAS, 7);
    expect(askedOf(NAS)).toEqual([]);
    let stop = startRecorded();
    await answer(NAS, 7, [happened(1, "read", 90)]);
    stop();
    await news(NAS, 8);
    expect(askedOf(NAS)).toHaveLength(1);
    stop = startRecorded();
    expect(ids()).toEqual([far(NAS, 1)]);
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", after: 7, limit: 5000 });
    await answer(NAS, 8, []);
    stop();
    // It was away while nobody looked, so nobody can say what it did.
    await tell({ ...NAS, state: "away" });
    await tell(NAS);
    await news(NAS, 9);
    stop = startRecorded();
    expect(ids()).toEqual([far(NAS, 1)]);
    expect(askedOf(NAS)[2]).toEqual({ project: "far-one", limit: 1000 });
    stop();
  });
});

describe("a paired computer that is away", () => {
  const AWAY = { ...NAS, state: "away" as const };
  beforeEach(async () => {
    await tell(NAS);
    await news(NAS, 7);
    await answer(NAS, 7, [happened(1, "read", 90), happened(2, "edit", 110)]);
  });

  it("keeps what was read, and is not asked", async () => {
    const { model } = recorded();
    await tell(AWAY);
    expect(recorded().model).toBe(model);
    readBack(NOON - 3 * DAY * MINUTE);
    await shown.wait(60_000);
    expect(askedOf(NAS)).toHaveLength(1);
  });

  it("holds nobody up who goes further back", async () => {
    await tell(NAS, STUDIO);
    await news(STUDIO, 4);
    await answer(STUDIO, 4, [happened(1, "read", -800)], true);
    expect(recorded().from).toBe(NOON - 800 * MINUTE);
    await tell(NAS, { ...STUDIO, state: "away" });
    expect(recorded().from).toBeNull();
  });

  it("is read whole again when it is back, and not before it said what it has", async () => {
    const { model } = recorded();
    await tell(AWAY);
    await tell(NAS);
    expect(askedOf(NAS)).toHaveLength(1);
    await news(NAS, 7);
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", limit: 1000 });
    await answer(NAS, 7, [happened(1, "read", 90), happened(2, "edit", 110)]);
    // What was read is still good: nothing is made anew.
    expect(recorded().model).toBe(model);
  });

  it("loses only what it has not any more, once it is read again", async () => {
    await tell(AWAY);
    await tell(NAS);
    await news(NAS, 9);
    expect(ids()).toEqual([far(NAS, 1), 1, far(NAS, 2)]);
    await answer(NAS, 9, [happened(2, "edit", 110), happened(3, "edit", 120)]);
    expect(ids()).toEqual([1, far(NAS, 2), far(NAS, 3)]);
    expect(recorded().model.tracks.flatMap(({ lanes }) => lanes)).not.toEqual([]);
  });

  it("whose answer comes after it went away is not listened to", async () => {
    await news(NAS, 8);
    const late = only(NAS);
    await tell(AWAY);
    await late.answer(page(8, [happened(3, "edit", 120)]));
    expect(ids()).toEqual([far(NAS, 1), 1, far(NAS, 2)]);
  });
});

describe("what a paired computer has not any more", () => {
  beforeEach(async () => {
    await tell(NAS, STUDIO);
    await news(NAS, 7);
    await news(STUDIO, 4);
    await answer(NAS, 7, [happened(1, "read", 90, { call: "codex/2" })]);
    await answer(STUDIO, 4, [happened(1, "read", 95, { call: "codex/2" })]);
  });

  it("goes with its pairing, and what the others have stays", async () => {
    await tell(STUDIO);
    expect(ids()).toEqual([far(STUDIO, 1), 1]);
    await tell({ ...STUDIO, state: "refused" });
    expect(ids()).toEqual([1]);
    expect(askedOf(null)).toHaveLength(1);
  });

  it("goes when its records are other ones", async () => {
    await news(NAS, 2, { calls: [] });
    expect(ids()).toEqual([far(STUDIO, 1), 1]);
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", limit: 1000 });
    await answer(NAS, 2, [happened(1, "edit", 105)]);
    expect(ids()).toEqual([far(STUDIO, 1), 1, far(NAS, 1)]);
  });

  it("goes with a conversation that was forgotten there, and only there it is asked", async () => {
    await news(NAS, 8, { calls: [] });
    expect(askedOf(NAS)[1]).toEqual({ project: "far-one", limit: 1000 });
    await answer(NAS, 8, []);
    expect(ids()).toEqual([far(STUDIO, 1), 1]);
    expect(askedOf(STUDIO)).toHaveLength(1);
    expect(askedOf(null)).toHaveLength(1);
  });

  it("is not lost when a conversation of this computer is forgotten", async () => {
    await shown.news(6, { ...FIRST, calls: [] });
    expect(ids()).toEqual([far(NAS, 1), far(STUDIO, 1)]);
    expect(askedOf(NAS)).toHaveLength(1);
    expect(askedOf(null).at(-1)).toEqual({ project: "one", limit: 1000 });
    expect(useData.getState().calls).toHaveLength(useFar.getState().calls.length);
  });

  it("stays when a question fails, and the next news ask for it", async () => {
    await news(NAS, 8);
    await only(NAS).refuse("internal", "Busy.");
    expect(ids()).toEqual([far(NAS, 1), far(STUDIO, 1), 1]);
    expect(recorded()).toMatchObject({ state: "ready", problem: null });
    await news(NAS, 9);
    expect(askedOf(NAS).at(-1)).toEqual({ project: "far-one", after: 7, limit: 5000 });
    await answer(NAS, 9, [happened(2, "edit", 120)]);
    expect(ids()).toContain(far(NAS, 2));
  });
});
