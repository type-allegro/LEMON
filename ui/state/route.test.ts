// A request goes to the host of the things it names, with the IDs as that host knows them
// (docs/inside.md section 9.3).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../../shared/app.ts";
import type { Computer } from "../../shared/bridge.ts";
import type { CodeRun, CodeRunAgent } from "../../shared/coderun.ts";
import { askHost } from "../bridge.ts";
import { setLanguage } from "../l10n/index.ts";
import { currentPlan, startData, useData } from "./data.ts";
import { decide, useDecisions } from "./decide.ts";
import { listen } from "./events.ts";
import { askAt, keyOf, placeAt } from "./far.ts";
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
  type Asked,
  type FakeBridge,
} from "./testing.ts";
import { useView } from "./view.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const SELF = { computer: "h-00000000000000ff", name: "laptop" };
const REPO = "a".repeat(40);
const OTHER = "b".repeat(40);

let bridge: FakeBridge;
let stops: (() => void)[] = [];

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
/** What a computer has: the same repository in a folder of its own, and one this computer has not. */
const there = (seq: number, change: Partial<AppState> = {}) =>
  state(seq, {
    projects: [project("far-one", { repo: REPO }), project("else", { repo: OTHER })],
    calls: [call("codex/2", { project: "far-one", session: 3, run: "r" })],
    requests: [request("q", { project: "far-one", session: 3 })],
    ...change,
  });
async function read(one: Computer, answer: AppState) {
  news(one, answer.seq);
  const { plan: _, ...rest } = answer;
  await only(one).answer(rest);
  if (openTo(one).length > 0) await only(one).answer(answer);
  expect(openTo(one)).toEqual([]);
}
const at = (one: Computer, project = "far-one") => placeAt(one.ref, project);
const key = (one: Computer, id: string) => `${id}@${one.ref}`;
/** What was asked last, and of whom. */
const last = (): Pick<Asked, "method" | "params" | "computer"> => {
  const { method, params, computer } = bridge.asked.at(-1)!;
  return { method, params, computer };
};

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  setLanguage("en");
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  useDecisions.setState({}, true);
  bridge = fakeBridge();
  vi.stubGlobal("window", { lemonade: bridge });
  stops = [startData(), listen()];
  // This computer shows the project `one`, and both paired ones have its repository.
  bridge.send({ type: "settings", settings: settings({ project: "one" }) });
  bridge.host("ready");
  await only(null).answer(
    state(5, { projects: [project("one", { repo: REPO })], calls: [call("codex/1")] }),
  );
  tell(NAS, STUDIO);
  await read(NAS, there(7));
  await read(STUDIO, there(4));
});
afterEach(() => {
  stops.forEach((stop) => stop());
  vi.useRealTimers();
});

describe("a request about things of this computer", () => {
  it("goes to the host here as it is", () => {
    const params = { session: 1, text: "Go on", change: "c" };
    void askHost("session.send", params);
    expect(last()).toEqual({ method: "session.send", params, computer: null });
    expect(last().params).toBe(params);
  });

  it("is not read for keys in its words", () => {
    const text = `Write to ops@${NAS.ref}`;
    void askHost("session.send", { session: 1, text, change: "c" });
    expect(last()).toMatchObject({ computer: null, params: { session: 1, text } });
    void askHost("file.write", { project: "one", path: text, text, was: text, change: "c" });
    expect(last()).toMatchObject({ computer: null, params: { path: text, text, was: text } });
  });

  it("goes to no paired computer because a number is large", () => {
    void askHost("app.changes", { project: "one", since: NOW, until: 2 ** 43 });
    expect(last()).toMatchObject({ computer: null, params: { since: NOW, until: 2 ** 43 } });
  });
});

describe("a request about a thing of a paired computer", () => {
  it("goes to the host of that computer, with the ID as that one knows it", () => {
    const [, far] = useData.getState().calls;
    expect(far).toMatchObject({ id: key(NAS, "codex/2"), session: keyOf(at(NAS), 3) });
    void askHost("session.send", { session: far!.session!, text: "Go on", change: "c" });
    expect(last()).toEqual({
      method: "session.send",
      params: { session: 3, text: "Go on", change: "c" },
      computer: NAS.ref,
    });
    void askHost("call.forget", { call: key(STUDIO, "codex/2"), change: "c" });
    expect(last()).toMatchObject({ computer: STUDIO.ref, params: { call: "codex/2" } });
  });

  it("names the project there in place of the one here", () => {
    const session = keyOf(at(NAS), 3);
    void askHost("changes.list", { workspace: "one", scope: { session } });
    expect(last()).toEqual({
      method: "changes.list",
      params: { workspace: "far-one", scope: { session: 3 } },
      computer: NAS.ref,
    });
    void askHost("app.words", { project: "one", events: [keyOf(at(NAS), 8), keyOf(at(NAS), 9)] });
    expect(last()).toMatchObject({ params: { project: "far-one", events: [8, 9] } });
  });

  it("reads the event a page of events ends at, and leaves a number of the journal", () => {
    const project = key(NAS, "far-one");
    void askHost("app.events", { project, before: keyOf(at(NAS), 8), limit: 5 });
    expect(last()).toEqual({
      method: "app.events",
      params: { project: "far-one", before: 8, limit: 5 },
      computer: NAS.ref,
    });
    void askHost("app.events", { project, after: 7, limit: 5 });
    expect(last()).toMatchObject({ computer: NAS.ref, params: { after: 7, limit: 5 } });
  });

  it("is about the project there when that is named by its key", () => {
    void askHost("git.status", { project: key(NAS, "far-one") });
    expect(last()).toEqual({
      method: "git.status",
      params: { project: "far-one" },
      computer: NAS.ref,
    });
    // One that this computer does not have.
    void askHost("plan.show", { workspace: key(STUDIO, "else") });
    expect(last()).toMatchObject({ computer: STUDIO.ref, params: { workspace: "else" } });
  });

  it("reads what a part of it names, and leaves its words alone", () => {
    const session = keyOf(at(NAS), 3);
    const text = `ops@${STUDIO.ref}`;
    void askHost("revert.preview", {
      workspace: "one",
      target: { kind: "files", scope: { task: text, since: 1 }, session, paths: [text], tree: "t" },
    });
    expect(last()).toEqual({
      method: "revert.preview",
      params: {
        workspace: "far-one",
        target: {
          ...{ kind: "files", scope: { task: text, since: 1 }, session: 3, paths: [text] },
          tree: "t",
        },
      },
      computer: NAS.ref,
    });
    void askHost("approval.removeRule", { rule: key(NAS, "rule-1"), change: "c" });
    expect(last()).toMatchObject({ computer: NAS.ref, params: { rule: "rule-1" } });
  });

  it("is not sent when it names things of two computers", async () => {
    const asked = bridge.asked.length;
    const events = [keyOf(at(NAS), 8), keyOf(at(STUDIO), 9)];
    const reply = await askHost("app.words", { project: "one", events });
    expect(bridge.asked).toHaveLength(asked);
    expect(reply).toEqual({
      ok: false,
      error: {
        kind: "invalid",
        message: "This names things of two computers, so it was not sent.",
        code: null,
      },
    });
  });

  it("is sent as it is when it says its computer itself", () => {
    void askAt(at(NAS), "session.send", { session: 3, text: "Go on", change: "c" });
    expect(last()).toMatchObject({ computer: NAS.ref, params: { session: 3 } });
    // IDs as that host knows them: a number of that size is its own.
    const params = { session: keyOf(at(STUDIO), 3), text: "Go on", change: "c" };
    void askHost("session.send", params, { computer: NAS.ref });
    expect(last()).toEqual({ method: "session.send", params, computer: NAS.ref });
  });

  it("gives the answer of that host, and its refusal", async () => {
    const asked = askHost("git.status", { project: key(NAS, "far-one") });
    const answer = { branch: "main" };
    await only(NAS).answer(answer);
    await expect(asked).resolves.toEqual({ ok: true, result: answer });
    const refused = askHost("git.look", { root: "/work", project: key(NAS, "far-one") } as never);
    await only(NAS).refuse("unsupported", "LEMON on nas cannot do this for another computer.");
    await expect(refused).resolves.toMatchObject({ ok: false, error: { kind: "unsupported" } });
  });
});

describe("a decision about a request of a paired computer", () => {
  it("goes to its host with a change of its own", async () => {
    const [far] = useData.getState().requests;
    expect(far!.id).toBe(key(NAS, "q"));
    const rule = { match: "exact", agent: "codex", session: far!.session, risk: [] } as never;
    const taken = decide(far!.id, "approval.decide", {
      approval: far!.id,
      decision: "allow",
      rule,
    });
    expect(last()).toMatchObject({
      method: "approval.decide",
      computer: NAS.ref,
      params: { approval: "q", decision: "allow", rule: { match: "exact", session: 3 } },
    });
    expect(last().params.change).toEqual(expect.any(String));
    await only(NAS).answer({ id: "q" });
    await expect(taken).resolves.toEqual({ answer: { id: "q" } });
    expect(useDecisions.getState()[far!.id]).toEqual({ state: "done", problem: null });
  });
});

describe("the plan of a paired computer", () => {
  it("is asked for its changes where it lives", async () => {
    news(NAS, 8);
    await only(NAS).answer({ seq: 8, plan: plan("p", []) });
    const shown = currentPlan();
    expect(shown?.id).toBe(key(NAS, "p"));
    void askHost("plan.changes", { plan: shown!.id, limit: 5 });
    expect(last()).toEqual({
      method: "plan.changes",
      params: { plan: "p", limit: 5 },
      computer: NAS.ref,
    });
  });
});

describe("work in copies of a paired computer", () => {
  const agent = (letter: string, session: number | null) =>
    ({ letter, session, tool: "codex", branch: `lemonade/copy-${letter}` }) as CodeRunAgent;
  const run = (more: Partial<CodeRun> = {}) =>
    ({
      id: "r",
      workspace: "far-one",
      agents: [agent("a", 3)],
      successor: null,
      ...more,
    }) as CodeRun;
  const here = {
    id: key(NAS, "r"),
    workspace: "one",
    successor: null,
    agents: [agent("a", keyOf(placeAt(NAS.ref, "far-one"), 3))],
  };

  it("is found again by the key a conversation names it with", async () => {
    const [, far] = useData.getState().calls;
    expect(far!.run).toBe(key(NAS, "r"));
    const asked = askHost("coderun.list", { workspace: far!.project, run: far!.run!, limit: 1 });
    expect(last()).toEqual({
      method: "coderun.list",
      params: { workspace: "far-one", run: "r", limit: 1 },
      computer: NAS.ref,
    });
    await only(NAS).answer({ runs: [run()] });
    const reply = await asked;
    expect(reply).toEqual({ ok: true, result: { runs: [here] } });
    expect(reply.ok && reply.result.runs.find(({ id }) => id === far!.run)).toBeTruthy();
  });

  it("comes back by its keys from what was done with it", async () => {
    const stopped = askHost("coderun.cancel", { run: key(NAS, "r"), command: "c" });
    expect(last()).toMatchObject({ computer: NAS.ref, params: { run: "r", command: "c" } });
    await only(NAS).answer(run({ state: "cancelled" }));
    await expect(stopped).resolves.toEqual({ ok: true, result: { ...here, state: "cancelled" } });

    const applied = askHost("coderun.approve", {
      ...{ run: key(NAS, "r"), digest: "d", files: ["a.ts"], command: "c" },
    });
    expect(last()).toMatchObject({ params: { run: "r", digest: "d", files: ["a.ts"] } });
    const rest = { of: "r", applied: ["a.ts"], files: ["b.ts"] };
    await only(NAS).answer({
      run: run({ successor: "r2", rest }),
      files: ["a.ts"],
      episode: 4,
      rest: ["b.ts"],
    });
    await expect(applied).resolves.toEqual({
      ok: true,
      result: {
        run: { ...here, successor: key(NAS, "r2"), rest: { ...rest, of: key(NAS, "r") } },
        files: ["a.ts"],
        episode: 4,
        rest: ["b.ts"],
      },
    });
  });

  it("is as its host says it in an answer that was asked of the computer itself", async () => {
    const asked = askAt(at(NAS), "coderun.list", { workspace: "far-one" });
    await only(NAS).answer({ runs: [run()] });
    await expect(asked).resolves.toEqual({ ok: true, result: { runs: [run()] } });
  });

  it("of this computer is as its host says it", async () => {
    const asked = askHost("coderun.list", { workspace: "one" });
    await only(null).answer({ runs: [run({ workspace: "one" })] });
    await expect(asked).resolves.toEqual({
      ok: true,
      result: { runs: [run({ workspace: "one" })] },
    });
  });
});
