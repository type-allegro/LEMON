// The lists of the window have the conversations and the requests of the paired computers too, each by
// its keys (docs/inside.md section 9.3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRequest, AppState } from "../../shared/app.ts";
import type { Computer } from "../../shared/bridge.ts";
import type { CodeRun, CodeRunAgent } from "../../shared/coderun.ts";
import { currentPlan, openRequests, startData, useData } from "./data.ts";
import { listen } from "./events.ts";
import { keyOf, placeAt } from "./far.ts";
import { folderOf, projectHere, runHere, whereIs } from "./keyed.ts";
import { useShell } from "./shell.ts";
import {
  call,
  computer,
  fakeBridge,
  plan,
  project,
  request,
  settings,
  state,
  step,
  type FakeBridge,
} from "./testing.ts";
import { useView } from "./view.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const MINUTE = 60_000;
const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const REPO = "a".repeat(40);
const OTHER = "b".repeat(40);

let bridge: FakeBridge;
let stops: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

const lists = () => useData.getState();
const ids = (list: readonly { id: string }[]) => list.map(({ id }) => id);
const openTo = (one: Computer | null) =>
  bridge.open().filter(({ computer }) => computer === (one?.ref ?? null));
const only = (one: Computer | null) => {
  const [asked, ...more] = openTo(one);
  expect(more).toEqual([]);
  if (!asked) throw new Error(`nothing was asked of ${one?.name ?? "this computer"}`);
  return asked;
};
const tell = (...computers: Computer[]) =>
  bridge.send({ type: "computers", computers, offer: null, self: SELF });
const news = (one: Computer, seq: number) =>
  bridge.send({ type: "farNews", computer: one.ref, seq });

/** The host of this computer says this, and shows the project `one`. */
async function here(change: Partial<AppState> = {}) {
  bridge.send({ type: "settings", settings: settings({ project: "one" }) });
  bridge.host("ready");
  await only(null).answer(state(5, { projects: [project("one", { repo: REPO })], ...change }));
}
/** What a computer has: the same repository in a folder of its own, and one this computer has not. */
const there = (seq: number, change: Partial<AppState> = {}) =>
  state(seq, {
    projects: [project("far-one", { repo: REPO }), project("else", { repo: OTHER })],
    ...change,
  });
/** Reads a computer whole: its lists first, and then the plan of the project that is on screen. */
async function read(one: Computer, answer: AppState) {
  news(one, answer.seq);
  const { plan: _, ...rest } = answer;
  await only(one).answer(rest);
  if (openTo(one).length > 0) await only(one).answer(answer);
  expect(openTo(one)).toEqual([]);
}
const at = (one: Computer, project = "far-one") => placeAt(one.ref, project);
const key = (one: Computer, id: string) => `${id}@${one.ref}`;

describe("the conversations in the lists", () => {
  it("are those of this computer, and behind them those a paired one has of a project here", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS);
    const theirs = call("codex/1", { project: "far-one", session: 3, run: "r", title: "there" });
    await read(NAS, there(7, { calls: [theirs] }));
    const [own, far, ...more] = lists().calls;
    expect(more).toEqual([]);
    expect(own).toMatchObject({ id: "codex/1", project: "one", session: 1 });
    expect(far).toEqual({
      ...theirs,
      id: key(NAS, "codex/1"),
      project: "one",
      run: key(NAS, "r"),
      session: keyOf(at(NAS), 3),
    });
  });

  it("tell where each one is", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS);
    await read(NAS, there(7, { calls: [call("codex/2", { project: "far-one", session: 3 })] }));
    const [own, far] = lists().calls;
    expect(whereIs(own!.id)).toBeNull();
    expect(whereIs(own!.session)).toBeNull();
    expect(whereIs(null)).toBeNull();
    const place = { computer: NAS.ref, name: "nas", project: "far-one", away: null };
    expect(whereIs(far!.id)).toEqual(place);
    expect(whereIs(far!.session)).toEqual(place);
    expect(whereIs(far!.id)).toBe(at(NAS));
  });

  it("leave out those of a project this computer does not have", async () => {
    await here();
    tell(NAS);
    await read(NAS, there(7, { calls: [call("codex/2", { project: "else" })] }));
    expect(lists().calls).toEqual([]);
  });

  it("keep two computers apart that give the same IDs", async () => {
    await here();
    tell(NAS, STUDIO);
    const theirs = call("codex/1", { project: "far-one", session: 3 });
    await read(NAS, there(7, { calls: [theirs] }));
    await read(STUDIO, there(4, { calls: [theirs] }));
    const [nas, studio] = lists().calls;
    expect(ids(lists().calls)).toEqual([key(NAS, "codex/1"), key(STUDIO, "codex/1")]);
    expect(nas!.session).not.toBe(studio!.session);
    expect(whereIs(nas!.session)?.computer).toBe(NAS.ref);
    expect(whereIs(studio!.session)?.computer).toBe(STUDIO.ref);
  });
});

describe("the requests in the lists", () => {
  it("are all of a paired computer, also of a project this one does not have", async () => {
    await here({ requests: [request("q", { at: 2 })] });
    tell(NAS);
    await read(
      NAS,
      there(7, {
        requests: [
          request("q", { project: "far-one", call: "codex/2", session: 3, at: 1 }),
          request("p", { project: "else", session: 4, at: 3 }),
        ],
      }),
    );
    expect(lists().requests).toMatchObject([
      { id: "q", project: "one", session: 1 },
      { id: key(NAS, "q"), project: "one", call: key(NAS, "codex/2"), session: keyOf(at(NAS), 3) },
      { id: key(NAS, "p"), project: key(NAS, "else"), call: null },
    ]);
    expect(lists().requests[2]!.session).toBe(keyOf(at(NAS, "else"), 4));
    expect(whereIs(lists().requests[2]!.project)).toMatchObject({ name: "nas", project: "else" });
    // Those that wait, the oldest first, whoever has them.
    expect(ids(openRequests(lists()))).toEqual([key(NAS, "q"), "q", key(NAS, "p")]);
  });

  it("have keys for everything they name", async () => {
    await here();
    tell(NAS);
    const rule = { match: "exact", agent: "codex", risk: [] };
    const details = {
      plan: { kind: "plan", plan: "p", text: null, steps: 2, size: 3, agents: [], keeps: [] },
      text: { kind: "plan", plan: null, text: "words", steps: 0, size: 0, agents: [], keeps: [] },
      apply: { kind: "apply", run: "r", files: [], rest: { of: "r0", applied: [], files: [] } },
      whole: { kind: "apply", run: "r", files: [] },
      conflict: { kind: "conflict", run: "r", path: "a.ts", sides: [] },
    } as unknown as Record<string, AppRequest["detail"]>;
    const offers = [
      { text: { code: "x", args: {}, text: "Always" }, rule: { ...rule, session: 3 } },
      { text: { code: "x", args: {}, text: "Everywhere" }, rule: { ...rule, session: null } },
    ] as unknown as AppRequest["offers"];
    await read(
      NAS,
      there(7, {
        requests: [
          request("tool", { project: "far-one", session: 3, offers }),
          ...Object.entries(details).map(([id, detail]) =>
            request(id, { project: "far-one", detail }),
          ),
        ],
      }),
    );
    const [tool, ...rest] = lists().requests;
    const session = keyOf(at(NAS), 3);
    expect(tool!.offers.map((offer) => offer.rule.session)).toEqual([session, null]);
    expect(tool!.offers[0]!.rule).toEqual({ ...rule, session });
    expect(rest.map(({ detail }) => detail)).toEqual([
      { ...details.plan, plan: key(NAS, "p") },
      details.text,
      {
        ...details.apply,
        run: key(NAS, "r"),
        rest: { of: key(NAS, "r0"), applied: [], files: [] },
      },
      { ...details.whole, run: key(NAS, "r") },
      { ...details.conflict, run: key(NAS, "r") },
    ]);
  });

  it("ask about what a partial approval left out in words of their own, here and there", async () => {
    const rest = { of: "r0", applied: [], files: [] };
    const detail = { kind: "apply", run: "r", files: [], rest } as unknown as AppRequest["detail"];
    await here({ requests: [request("mine", { detail }), request("whole")] });
    tell(NAS);
    await read(NAS, there(7, { requests: [request("theirs", { project: "far-one", detail })] }));
    expect(lists().requests.map(({ id, title }) => [id, title.code])).toEqual([
      ["mine", "ask.title.applyRest"],
      ["whole", "x"],
      [key(NAS, "theirs"), "ask.title.applyRest"],
    ]);
  });
});

describe("the lists while things change", () => {
  const theirs = () => [call("codex/2", { project: "far-one", session: 3 })];
  const asked = () => [request("q", { project: "far-one", session: 3 })];

  it("are the same while nothing in them changed", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS);
    await read(NAS, there(7, { calls: theirs(), requests: asked() }));
    const before = lists();
    // The host here tells the same again, and so does the other one.
    bridge.send({ type: "news", seq: 6 });
    await only(null).answer({ seq: 6, calls: [call("codex/1")], requests: [] });
    news(NAS, 8);
    await only(NAS).answer({ seq: 8, calls: theirs(), requests: asked() });
    expect(lists().seq).toBe(6);
    expect(lists().calls).toBe(before.calls);
    expect(lists().requests).toBe(before.requests);
    expect(openRequests(lists())).toBe(openRequests(before));
  });

  it("take what the host here says without losing those of a paired computer", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS);
    await read(NAS, there(7, { calls: theirs(), requests: asked() }));
    const [, far] = lists().calls;
    bridge.send({ type: "news", seq: 6 });
    await only(null).answer({
      seq: 6,
      calls: [call("codex/1", { state: "idle" }), call("codex/3")],
      requests: [request("own")],
    });
    expect(ids(lists().calls)).toEqual(["codex/1", "codex/3", key(NAS, "codex/2")]);
    expect(lists().calls[0]!.state).toBe("idle");
    expect(lists().calls[2]).toBe(far);
    expect(ids(lists().requests)).toEqual(["own", key(NAS, "q")]);
    // An answer that leaves a list out has not changed it.
    bridge.send({ type: "news", seq: 7 });
    const before = lists();
    await only(null).answer({ seq: 7 });
    expect(lists().calls).toBe(before.calls);
    expect(lists().requests).toBe(before.requests);
  });

  it("take what a paired computer says without drawing the others again", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS);
    await read(NAS, there(7, { calls: theirs(), requests: asked() }));
    const [own] = lists().calls;
    news(NAS, 8);
    await only(NAS).answer({
      seq: 8,
      calls: [...theirs(), call("codex/4", { project: "far-one" })],
      requests: [request("q", { project: "far-one", session: 3, state: "ended" })],
    });
    expect(ids(lists().calls)).toEqual(["codex/1", key(NAS, "codex/2"), key(NAS, "codex/4")]);
    expect(lists().calls[0]).toBe(own);
    expect(lists().requests).toMatchObject([{ id: key(NAS, "q"), state: "ended" }]);
    expect(openRequests(lists())).toEqual([]);
  });

  it("keep what was read of a computer that is away, and say since when", async () => {
    await here();
    tell(NAS);
    await read(NAS, there(7, { calls: theirs(), requests: asked() }));
    const before = lists();
    vi.setSystemTime(NOW + 3 * MINUTE);
    tell({ ...NAS, state: "away" });
    // Nothing of the things themselves changed: only their place did.
    expect(lists().calls).toBe(before.calls);
    expect(lists().requests).toBe(before.requests);
    expect(whereIs(lists().calls[0]!.id)).toMatchObject({ name: "nas", away: NOW });
    expect(whereIs(lists().requests[0]!.session)).toMatchObject({ away: NOW });
    tell(NAS);
    expect(whereIs(lists().calls[0]!.id)).toMatchObject({ away: null });
  });

  it("let go of the things of a computer that is paired no more", async () => {
    await here({ calls: [call("codex/1")] });
    tell(NAS, STUDIO);
    await read(NAS, there(7, { calls: theirs(), requests: asked() }));
    await read(STUDIO, there(4, { calls: theirs() }));
    tell(STUDIO);
    expect(ids(lists().calls)).toEqual(["codex/1", key(STUDIO, "codex/2")]);
    expect(lists().requests).toEqual([]);
  });

  it("move a conversation to the project that is on screen when two here are one repository", async () => {
    await here({
      projects: [project("one", { repo: REPO }), project("two", { repo: REPO, called: 9 })],
    });
    tell(NAS);
    await read(NAS, there(7, { calls: theirs() }));
    expect(lists().calls).toMatchObject([{ project: "one" }]);
    useView.getState().showProject("two");
    expect(lists().calls).toMatchObject([{ id: key(NAS, "codex/2"), project: "two" }]);
  });
});

describe("the plan of a paired computer on screen", () => {
  it("has a key for its ID, and for its conversations as before", async () => {
    await here({ plan: null });
    tell(NAS);
    const theirs = plan("p", [step("a", { owners: ["codex/2", `codex/1@${SELF.computer}`] })]);
    await read(NAS, there(7, { plan: theirs }));
    expect(currentPlan()).toMatchObject({
      id: key(NAS, "p"),
      title: "p",
      steps: [{ id: "a", owners: [key(NAS, "codex/2"), "codex/1"] }],
    });
    expect(whereIs(currentPlan()!.id)).toMatchObject({ name: "nas", project: "far-one" });
  });
});

describe("work in copies of a paired computer", () => {
  const agent = (letter: string, session: number | null) =>
    ({ letter, session, tool: "codex", branch: `lemonade/copy-${letter}` }) as CodeRunAgent;
  const run = (more: Partial<CodeRun> = {}) =>
    ({
      ...{ id: "r", workspace: "far-one", agents: [agent("a", 3), agent("b", null)] },
      ...{ successor: null },
      ...more,
    }) as CodeRun;

  it("has keys for what it names, and the project here", async () => {
    await here();
    tell(NAS);
    await read(NAS, there(7));
    const rest = { of: "r0", applied: ["a.ts"], files: ["b.ts"] };
    expect(runHere(NAS.ref, run({ successor: "r2", rest }))).toEqual({
      ...run(),
      id: key(NAS, "r"),
      workspace: "one",
      successor: key(NAS, "r2"),
      rest: { ...rest, of: key(NAS, "r0") },
      agents: [agent("a", keyOf(at(NAS), 3)), agent("b", null)],
    });
    expect(runHere(NAS.ref, run())).not.toHaveProperty("rest");
  });

  it("names a project that is only there by its key", async () => {
    await here();
    tell(NAS);
    await read(NAS, there(7));
    expect(runHere(NAS.ref, run({ workspace: "else" })).workspace).toBe(key(NAS, "else"));
    expect(projectHere(at(NAS, "else"))).toBe(key(NAS, "else"));
    expect(projectHere(at(NAS))).toBe("one");
  });
});

describe("the folder a thing is in", () => {
  it("is the project there for a thing of a paired computer, and the one here for all else", async () => {
    await here({ requests: [request("own")] });
    tell(NAS);
    const theirs = call("codex/2", { project: "far-one", session: 3 });
    const asked = [
      request("q", { project: "far-one", session: 3 }),
      request("p", { project: "else", session: 4 }),
    ];
    await read(NAS, there(7, { calls: [theirs], requests: asked }));
    // One repository on both computers is one project on screen, and its folder there is another one.
    expect(folderOf(key(NAS, "codex/2"), "one")).toBe(key(NAS, "far-one"));
    expect(folderOf(key(NAS, "q"), "one")).toBe(key(NAS, "far-one"));
    expect(folderOf(key(NAS, "p"), key(NAS, "else"))).toBe(key(NAS, "else"));
    // A project there names itself.
    expect(folderOf(key(NAS, "far-one"), "one")).toBe(key(NAS, "far-one"));
    for (const thing of ["own", "codex/1", 4, null]) expect(folderOf(thing, "one")).toBe("one");
  });
});
