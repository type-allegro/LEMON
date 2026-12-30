// @vitest-environment jsdom
// The parts for the folder of a paired computer (docs/inside.md section 9.3): they ask its host alone,
// by the ID that one knows, name it in their head, ask again at its news, and stand still while it is away.
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, GitFile } from "../../shared/app.ts";
import type { Computer } from "../../shared/bridge.ts";
import { useRecorded } from "../pro/data/recorded.ts";
import { setLanguage } from "../l10n/index.ts";
import { startData, useData } from "../state/data.ts";
import { useDecisions } from "../state/decide.ts";
import { listen } from "../state/events.ts";
import { useFar } from "../state/far.ts";
import { forgetLoaded } from "../state/loaded.ts";
import { useShell } from "../state/shell.ts";
import {
  call,
  computer,
  fakeBridge,
  project,
  request,
  settings,
  state,
  type FakeBridge,
} from "../state/testing.ts";
import { useView } from "../state/view.ts";
import { Branches } from "../timeline/changes/Branches.tsx";
import type { Named } from "../timeline/changes/Chart.tsx";
import { Git } from "../timeline/changes/Git.tsx";
import { useDeed } from "./deed.ts";
import { BranchList, ChecksField, CommitBox, folderOfResult, PushLine } from "./index.ts";
import { branch, branches, later, preview, status } from "./testing.ts";

const NOW = new Date(2026, 11, 29, 14, 31).getTime();
const NAS = computer("nas", 1);
const STUDIO = computer("studio", 2);
const REPO = "a".repeat(40);
const OTHER = "b".repeat(40);
/** The folder there, as a screen names it, and as its own host does. */
const THERE = `far-one@${NAS.ref}`;
const AWAY = "nas is not connected now. This is what it had at 14:31.";
const TARGET = { remote: "origin", branch: "main", follows: true, ahead: 2, behind: 0 };
const A: GitFile = { path: "src/a.ts", status: "modified" };
const FILES = ["src/a.ts"];

let bridge: FakeBridge;
let stops: (() => void)[] = [];
beforeAll(() => vi.useFakeTimers({ now: NOW, toFake: ["performance", "Date"] }));
afterAll(() => vi.useRealTimers());

const openTo = (one: Computer | null) =>
  bridge.open().filter((asked) => asked.computer === (one?.ref ?? null));
/** What went to a method, and to which computer. */
const sent = (method: string) =>
  bridge.asked
    .filter((asked) => asked.method === method)
    .map(({ computer: to, params: { change: _change, ...params } }) => ({ to, params }));
/** Answers every open question to a method at this computer. */
const answer = (method: string, result: unknown, at: Computer | null = NAS) =>
  act(async () => {
    const all = openTo(at).filter((asked) => asked.method === method);
    if (all.length === 0) throw new Error(`Nobody asked ${at?.name} for ${method}`);
    for (const asked of all) await asked.answer(structuredClone(result));
  });
const tell = (...computers: Computer[]) =>
  act(async () =>
    bridge.send({
      ...{ type: "computers", computers, offer: null },
      self: { computer: "h-00000000000000ff", name: "laptop" },
    }),
  );
const goesAway = () => tell({ ...NAS, state: "away" }, STUDIO);
/** A paired computer tells of news, and says what it has. */
async function read(one: Computer, answered: AppState): Promise<void> {
  await act(async () => {
    bridge.send({ type: "farNews", computer: one.ref, seq: answered.seq });
    for (let left = 3; left > 0; left -= 1)
      for (const asked of openTo(one).filter(({ method }) => method === "app.state"))
        await asked.answer(answered);
  });
}
const has = (seq: number, change: Partial<AppState> = {}) =>
  state(seq, {
    projects: [
      project("far-one", { repo: REPO, checks: { set: null, found: "npm test" } }),
      project("else", { repo: OTHER }),
    ],
    ...change,
  });

beforeEach(async () => {
  later();
  setLanguage("en");
  useShell.setState(useShell.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  useDecisions.setState({}, true);
  bridge = fakeBridge();
  window.lemonade = bridge;
  stops = [startData(), listen()];
  bridge.send({ type: "settings", settings: settings({ project: "one" }) });
  bridge.host("ready");
  await openTo(null)[0]!.answer(state(5, { projects: [project("one", { repo: REPO })] }));
  await tell(NAS, STUDIO);
  await read(NAS, has(7));
  await read(STUDIO, has(3, { projects: [project("studio-one", { repo: REPO })] }));
});
afterEach(() => {
  cleanup();
  stops.forEach((stop) => stop());
  forgetLoaded();
});

const part = (name: string) => screen.getByRole("group", { name });
const press = (name: string | RegExp) =>
  act(async () => screen.getByRole("button", { name }).click());
/** What can be pressed or written in. */
const live = () =>
  [...document.querySelectorAll<HTMLElement>(".git :is(button, input, textarea)")].filter(
    (one) => !one.matches(":disabled"),
  );

describe("the commit", () => {
  const box = () =>
    render(<CommitBox project={THERE} files={FILES} title="Cut months" look="canvas" />);

  it("is that of the folder there, asked of its host and named after it", async () => {
    box();
    expect(sent("git.status")).toEqual([
      { to: NAS.ref, params: { project: "far-one", files: FILES } },
    ]);
    const known = status({ files: [A], target: { ...TARGET, ahead: 0 } });
    await answer("git.status", known);
    await answer("git.status", known);
    expect(part("Commit on nas").querySelector(".where")?.textContent).toBe("nas");
    // The push in the same card says it no second time.
    expect(document.querySelectorAll(".where")).toHaveLength(1);
    await press(/^Commit/);
    expect(sent("git.commit")).toEqual([
      { to: NAS.ref, params: { project: "far-one", message: "Cut months", files: FILES } },
    ]);
    await answer("git.commit", { commit: "4f9b4dd8", files: [A] });
    await answer("git.status", status({ target: { ...TARGET, ahead: 1 } }));
    expect(screen.getByText("4f9b4dd")).toBeTruthy();
    expect(document.querySelectorAll(".where")).toHaveLength(1);
    expect(sent("git.status").every(({ to }) => to === NAS.ref)).toBe(true);
  });

  it("asks again at the news of its computer, and not at those of another one", async () => {
    box();
    await answer("git.status", status({ files: [A] }));
    await answer("git.status", status({ files: [A] }));
    const asked = sent("git.status").length;
    await read(STUDIO, has(4, { projects: [project("studio-one", { repo: REPO })] }));
    expect(sent("git.status")).toHaveLength(asked);
    await read(NAS, has(8));
    expect(sent("git.status").length).toBeGreaterThan(asked);
    // The field stays while they are on their way.
    expect(screen.getByRole("textbox")).toBeTruthy();
    await answer("git.status", status());
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("stands still while its computer is away, and goes on where it was", async () => {
    box();
    await answer("git.status", status({ files: [A], target: TARGET }));
    await answer("git.status", status({ files: [A], target: TARGET }));
    const field = screen.getByRole<HTMLTextAreaElement>("textbox");
    act(() => field.focus());
    const asked = bridge.asked.length;
    await goesAway();
    expect(screen.getByText(AWAY)).toBeTruthy();
    expect(field.isConnected && field.value).toBe("Cut months");
    expect(live()).toEqual([]);
    // The field is off, and the focus waits in the part.
    expect(document.activeElement).toBe(part("Commit on nas"));
    await press(/^Commit/);
    expect(bridge.asked).toHaveLength(asked);
    await tell(NAS, STUDIO);
    expect(screen.queryByText(AWAY)).toBeNull();
    expect(live()).not.toEqual([]);
    // Nobody heard of what came there meanwhile.
    expect(sent("git.status").length).toBeGreaterThan(asked === 0 ? 0 : 2);
    await answer("git.status", status({ files: [A], target: TARGET }));
    await press(/^Commit/);
    expect(sent("git.commit")).toHaveLength(1);
  });

  it("does not take for an answer that its computer went away under a question", async () => {
    box();
    const asked = openTo(NAS);
    expect(asked).not.toEqual([]);
    await goesAway();
    await act(async () => {
      for (const one of asked) await one.refuse("away", "nas is not connected now.");
    });
    expect(screen.queryByRole("alert")).toBeNull();
    await tell(NAS, STUDIO);
    // It is asked again, and until that is answered nothing went wrong.
    expect(screen.queryByRole("alert")).toBeNull();
    await answer("git.status", status({ files: [A] }));
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("does not say that it reads what it cannot read", async () => {
    await goesAway();
    const asked = bridge.asked.length;
    box();
    expect(bridge.asked).toHaveLength(asked);
    expect(screen.getByText(AWAY)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the push", () => {
  it("asks once and goes to the host there", async () => {
    render(<PushLine project={THERE} look="timeline" />);
    await answer("git.status", status({ target: TARGET }));
    expect(part("Push on nas").querySelector(".where")?.textContent).toBe("nas");
    await press("Push 2 commits to origin/main");
    expect(sent("git.push")).toEqual([]);
    later();
    await press("Push");
    expect(sent("git.push")).toEqual([{ to: NAS.ref, params: { project: "far-one" } }]);
  });

  it("pulls there first where the remote has newer commits", async () => {
    render(<PushLine project={THERE} look="timeline" />);
    await answer("git.status", status({ target: { ...TARGET, behind: 3 } }));
    await press("Pull and push");
    expect(sent("git.pull")).toEqual([{ to: NAS.ref, params: { project: "far-one" } }]);
    later();
    await answer("git.pull", {
      ...{ branch: "origin/main", into: "main", how: "merge", commit: "m", commits: 3 },
      ...{ files: [], moreFiles: 0 },
    });
    expect(sent("git.push")).toEqual([{ to: NAS.ref, params: { project: "far-one" } }]);
  });

  it("takes the remote that is chosen for a branch that follows none", async () => {
    render(<PushLine project={THERE} look="timeline" />);
    const why = { code: "git.refused.severalRemotes", args: {}, text: "There are several." };
    await answer(
      "git.status",
      status({ remotes: ["origin", "upstream"], refused: { commit: null, push: why } }),
    );
    await press("Push to origin");
    expect(sent("git.push")).toEqual([
      { to: NAS.ref, params: { project: "far-one", remote: "origin" } },
    ]);
  });

  it("has no task for a conflict there, and says why", async () => {
    render(<PushLine project={THERE} look="timeline" />);
    await answer("git.status", status({ target: { ...TARGET, behind: 3 } }));
    await press("Pull and push");
    const refusal = {
      ...{ code: "branch.refused.conflicts", text: "The two conflict." },
      args: { branch: "origin/main", into: "main", paths: "src/a.ts" },
    };
    const { answer: _answer, ...asked } = openTo(NAS).find(({ method }) => method === "git.pull")!;
    await act(() => asked.refuse("conflict", refusal.text));
    // The fake bridge gives a refusal its text alone.
    act(() => {
      const key = Object.keys(useDecisions.getState()).find((one) => one.startsWith("git.pull:"))!;
      const problem = { kind: "conflict", message: refusal.text, ...refusal };
      useDecisions.setState({ [key]: { state: "refused", problem } });
    });
    expect(sent("branch.preview")).toEqual([
      { to: NAS.ref, params: { project: "far-one", branch: "origin/main" } },
    ]);
    expect(screen.queryByRole("button", { name: "Start a task for it" })).toBeNull();
    expect(screen.getByText("New tasks start only in the folders of this computer.")).toBeTruthy();
  });

  it("does not take the folder there for the one here", async () => {
    render(
      <>
        <PushLine project="one" look="timeline" />
        <PushLine project={THERE} look="timeline" />
      </>,
    );
    await answer("git.status", status({ target: { ...TARGET, ahead: 1 } }), null);
    await answer("git.status", status({ target: TARGET }));
    expect(screen.getAllByRole("button").map((one) => one.ariaLabel)).toEqual([
      "Push 1 commit to origin/main",
      "Push 2 commits to origin/main",
    ]);
    expect(part("Push").querySelector(".where")).toBeNull();
  });
});

describe("the branches", () => {
  const list = (isQuiet = false) =>
    render(<BranchList project={THERE} look="timeline" isQuiet={isQuiet} />);
  const READY = status({ target: { ...TARGET, ahead: 0 } });

  it("are those there, with their preview and Apply", async () => {
    list();
    await answer("git.status", READY);
    await answer("git.branches", branches([branch("fix/day")]));
    expect(part("Branches on nas").querySelector(".where")?.textContent).toBe("nas");
    await press(/^fix\/day/);
    expect(sent("branch.preview")).toEqual([
      { to: NAS.ref, params: { project: "far-one", branch: "fix/day" } },
    ]);
    await answer("branch.preview", preview("fix/day"));
    await press("Apply to main");
    expect(sent("branch.apply")).toEqual([
      { to: NAS.ref, params: { project: "far-one", branch: "fix/day", digest: "d-fix/day" } },
    ]);
    later();
    await answer("branch.apply", { branch: "fix/day", into: "main", how: "forward", commits: 3 });
    expect(screen.getByText("main moved forward by 3 commits")).toBeTruthy();
    await press("Fetch");
    expect(sent("git.fetch")).toEqual([{ to: NAS.ref, params: { project: "far-one" } }]);
  });

  it("name the conversation and the Run that work there by what their own host calls them", async () => {
    const mine = call("codex/1", { title: "Sort the list here", state: "working" });
    const theirs = call("codex/1", { title: "Sort the list there", project: "far-one" });
    act(() => useData.setState(({ calls }) => ({ calls: [mine, ...calls] })));
    await read(NAS, has(8, { calls: [theirs], runs: 4 }));
    list();
    await answer("git.status", READY);
    const at = { path: "/copies/1", call: "codex/1", run: null };
    const run = { path: "/copies/7", call: null, run: "run-7" };
    await answer(
      "git.branches",
      branches([branch("codex/sort", { worktree: at }), branch("lemon/run-7", { worktree: run })]),
    );
    expect(sent("coderun.list")).toEqual([{ to: NAS.ref, params: { workspace: "far-one" } }]);
    const told = { id: "run-7", title: "Totals of a year", state: "running" };
    await answer("coderun.list", {
      runs: [{ ...told, workspace: "far-one", successor: null, agents: [] }],
    });
    const rows = screen.getAllByRole("listitem").map((one) => one.textContent);
    expect(rows[0]).toContain("An agent works hereSort the list there");
    expect(rows[1]).toContain("An agent works hereTotals of a year");
    // The news of the Runs there asks again, and that of the Runs here does not.
    act(() => useData.setState(({ runs }) => ({ runs: runs + 1 })));
    expect(sent("coderun.list")).toHaveLength(1);
    await read(NAS, has(9, { calls: [theirs], runs: 5 }));
    expect(sent("coderun.list")).toHaveLength(2);
  });

  it("are not there while a quiet list has nothing to say", async () => {
    const { container } = list(true);
    expect(container.innerHTML).toBe("");
    await answer("git.status", READY);
    await answer("git.branches", branches([]));
    expect(container.innerHTML).toBe("");
    await read(NAS, has(8));
    await answer("git.branches", branches([branch("fix/day")]));
    expect(part("Branches on nas")).toBeTruthy();
  });

  it("stay in a quiet list after a Fetch that found nothing", async () => {
    const { container } = list(true);
    await answer("git.status", READY);
    await answer("git.branches", branches([branch("fix/day")]));
    await press("Fetch");
    await answer("git.fetch", { fetched: NOW, changed: 0 });
    await answer("git.branches", branches([]));
    expect(container.textContent).toContain("Nothing new");
  });

  it("stand still with the preview that is open while their computer is away", async () => {
    list();
    await answer("git.status", READY);
    await answer("git.branches", branches([branch("fix/day")]));
    await press(/^fix\/day/);
    await answer("branch.preview", preview("fix/day"));
    const asked = bridge.asked.length;
    await goesAway();
    expect(screen.getByText(AWAY)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Preview of fix/day" })).toBeTruthy();
    expect(live()).toEqual([]);
    expect(bridge.asked).toHaveLength(asked);
    await tell(NAS, STUDIO);
    expect(sent("git.branches")).toHaveLength(2);
    expect(sent("branch.preview")).toHaveLength(2);
  });
});

describe("what is done there", () => {
  it("is ready only while its computer is there, and not the one of another folder", async () => {
    const { result } = renderHook(() => useDeed(`push:${THERE}`, "git.push", THERE));
    const here = renderHook(() => useDeed("push:one", "git.push", "one"));
    expect(result.current.isReady).toBe(true);
    await goesAway();
    expect(result.current.isReady).toBe(false);
    expect(here.result.current.isReady).toBe(true);
    await tell(NAS, STUDIO);
    expect(result.current.isReady).toBe(true);
  });
});

describe("the check command", () => {
  const field = () => screen.getByRole<HTMLInputElement>("textbox");
  const type = (text: string) =>
    act(() => {
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      set!.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enter = () =>
    act(async () => {
      field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  const row = () =>
    render(
      <ChecksField project={THERE} look="canvas" of={{ name: "expense-cli", above: "work" }} />,
    );

  it("is the one its host has, and is saved there", async () => {
    row();
    expect(field().ariaLabel).toBe("Check command of expense-cli (work) on nas");
    expect(field().placeholder).toBe("npm test");
    expect(document.querySelector(".where")?.textContent).toBe("nas");
    type("npm run check");
    await enter();
    expect(sent("app.checks")).toEqual([
      { to: NAS.ref, params: { project: "far-one", command: "npm run check" } },
    ]);
    await answer("app.checks", { set: "npm run check", found: "npm test" });
    expect(screen.getByRole("status").textContent).toBe("Saved");
    expect(field().value).toBe("npm run check");
    // What its host tells later counts more than the answer.
    const checks = { set: "make test", found: null };
    await read(NAS, has(9, { projects: [project("far-one", { repo: REPO, checks })] }));
    expect(field().value).toBe("make test");
  });

  it("stays with what is typed while its computer is away, and nothing is sent", async () => {
    row();
    type("npm run check");
    await goesAway();
    expect(screen.getByText(AWAY)).toBeTruthy();
    expect(field().value).toBe("npm run check");
    expect(live()).toEqual([]);
    cleanup();
    expect(sent("app.checks")).toEqual([]);
  });
});

describe("the folder of a result", () => {
  it("is the one there, also once its request is gone and another folder is on screen", async () => {
    const projects = [project("far-one", { repo: REPO }), project("second", { repo: REPO })];
    const result = request("apply-9", { project: "second", state: "ended" });
    await read(NAS, has(8, { projects, requests: [result] }));
    const told = useData.getState().requests.find(({ id }) => id === `apply-9@${NAS.ref}`)!;
    expect(told.project).toBe("one");
    expect(folderOfResult(told)).toBe(`second@${NAS.ref}`);
    await read(NAS, has(9, { projects, requests: [] }));
    expect(useFar.getState().requests).toEqual([]);
    expect(folderOfResult(told)).toBe(`second@${NAS.ref}`);
  });

  it("is the project of the request for one of this computer", () => {
    expect(folderOfResult(request("apply-10"))).toBe("one");
  });
});

describe("two folders of one repository on a computer", () => {
  it("are told apart by their names", async () => {
    const projects = [
      project("far-one", { repo: REPO, name: "expense-cli", above: "work" }),
      project("second", { repo: REPO, name: "expense-cli", above: "old" }),
    ];
    render(<PushLine project={THERE} look="timeline" />);
    await answer("git.status", status({ target: TARGET }));
    expect(part("Push on nas").querySelector(".git-where")?.textContent).toBe("nas");
    await read(NAS, has(8, { projects }));
    expect(document.querySelector(".git-where")?.textContent).toBe("nasexpense-cliwork");
    expect(part("Push on nas, expense-cli (work)")).toBeTruthy();
  });
});

describe("the changes with a set of a paired computer", () => {
  const set = { task: "step:a", files: [{ path: "src/a.ts" }] };
  const named = { name: "Cut months", set } as unknown as Named;
  const groups = () => screen.getAllByRole("group").map((one) => one.ariaLabel);
  beforeEach(() => useRecorded.setState({ project: "one" }));
  afterEach(() => useRecorded.setState(useRecorded.getInitialState(), true));
  const answerAll = async () => {
    await answer("git.status", status({ files: [A], target: TARGET }));
    await answer("git.status", status({ target: { ...TARGET, ahead: 1 } }), null);
  };

  it("commit it in its folder, and leave the push here a line of its own", async () => {
    render(
      <>
        <Git named={named} folder={THERE} />
        <Branches folder={THERE} />
      </>,
    );
    await answerAll();
    expect(sent("git.status").filter(({ params }) => params.files?.toString() !== "")).toEqual([
      { to: NAS.ref, params: { project: "far-one", files: FILES } },
    ]);
    // The push of the folder there stands in its commit, and once.
    expect(groups().filter((name) => name?.startsWith("Push"))).toEqual(["Push", "Push"]);
    expect(groups()).toContain("Commit on nas");
  });

  it("are those of the project on screen without a folder", async () => {
    render(<Git named={named} />);
    expect(sent("git.status")).toEqual([{ to: null, params: { project: "one", files: FILES } }]);
    expect(groups()).toEqual(["Commit"]);
  });
});
