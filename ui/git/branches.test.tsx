// @vitest-environment jsdom
// The list of the branches: what its rows and its head say, `Fetch`, and what stays of a branch that
// was applied.
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Call } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { useRecorded } from "../pro/data/recorded.ts";
import { useData } from "../state/data.ts";
import { entriesOf, type Came } from "./branches.ts";
import { BranchList } from "./index.ts";
import { branch, branches, later, preview, status, useHost } from "./testing.ts";

const host = useHost();
const KNOWN = status({
  target: { remote: "origin", branch: "main", follows: true, ahead: 0, behind: 0 },
});
const NO_REMOTE = { code: "git.refused.noRemote", args: {}, text: "No remote." };
const MERGING = { code: "git.refused.merging", args: {}, text: "A merge is not finished." };

let count = 0;
let project = "";
beforeEach(() => {
  project = `branches${count++}`;
  useData.setState({ calls: [] });
});
afterEach(() => setLanguage("en"));

async function open(told: ReturnType<typeof branches>, known = KNOWN) {
  const view = render(<BranchList project={project} look="timeline" />);
  await host.answer("git.status", known);
  await host.answer("git.branches", told);
  return view;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => act(async () => button(name).click());
const rows = () => screen.queryAllByRole("listitem").map((one) => one.textContent);
const part = () => screen.getByRole("group", { name: /^(Branches|브랜치)$/ });

describe("the rows", () => {
  it("say the name, the remote, the newest commit, and the commits on both sides", async () => {
    const at = new Date().setHours(9, 5, 0, 0);
    await open(
      branches([
        branch("fix/day", { title: "Keep the day", at, ahead: 1 }),
        branch("origin/csv", { remote: "origin", title: "Read a CSV", at, ahead: 5, behind: 12 }),
      ]),
    );
    expect(rows()).toEqual([
      "fix/day1 commitKeep the day09:05",
      "origin/csvfrom origin5 commits12 behindRead a CSV09:05",
    ]);
    const tip = screen.getByText("12 behind").dataset.tip;
    expect(tip).toBe("main has 12 commits that this branch does not have");
    act(() => setLanguage("ko"));
    expect(rows()).toEqual([
      "fix/day커밋 1개Keep the day09:05",
      "origin/csv원격 저장소 origin커밋 5개12개 뒤처짐Read a CSV09:05",
    ]);
  });

  it("say the day of a commit that is of another one", async () => {
    await open(branches([branch("old", { at: new Date(2024, 1, 3, 14, 31).getTime() })]));
    expect(rows()[0]).toMatch(/Feb 3.*14:31$/);
  });

  it("name the conversation that has a turn in the folder of a branch", async () => {
    const call = { id: "codex/1", title: "Sort the list by date", state: "working" } as Call;
    useData.setState({ calls: [call] });
    const worktree = { path: "/copies/1", call: "codex/1", run: null };
    await open(branches([branch("codex/sort", { worktree }), branch("fix/day")]));
    expect(rows()[0]).toContain("An agent works hereSort the list by date");
    expect(rows()[1]).not.toContain("An agent works here");
    act(() => setLanguage("ko"));
    expect(rows()[0]).toContain("에이전트가 작업 중Sort the list by date");
  });

  it("name the Run whose agents work, and nobody once it waits for the person", async () => {
    const worktree = { path: "/copies/7", call: null, run: "run-7" };
    await open(branches([branch("lemon/run-7", { worktree })]));
    // The host names the Run for as long as its copy is there.
    expect(rows()[0]).toContain("An agent works here");
    const run = { id: "run-7", title: "Totals of a year", state: "running" };
    await host.answer("coderun.list", { runs: [run] });
    expect(rows()[0]).toContain("An agent works hereTotals of a year");
    act(() => useData.setState(({ runs }) => ({ runs: runs + 1 })));
    await host.answer("coderun.list", { runs: [{ ...run, state: "verified" }] });
    expect(rows()[0]).not.toContain("An agent works here");
  });

  it("are the first eight until the others are asked for, and what is left out is a count", async () => {
    const all = Array.from({ length: 11 }, (_, i) => branch(`topic-${i}`));
    await open(branches(all, { more: 1 }));
    expect(rows()).toHaveLength(8);
    expect(part().textContent).not.toContain("not listed");
    await press("Show 3 more");
    expect(rows()).toHaveLength(11);
    expect(part().textContent).toContain("1 more branch is not listed");
    act(() => setLanguage("ko"));
    expect(part().textContent).toContain("목록에 없는 브랜치가 1개 더 있습니다");
  });
});

describe("the head", () => {
  it("is one quiet line without a branch", async () => {
    await open(branches([]));
    expect(part().textContent).toBe("No branch to apply to main.Not fetched yetFetch");
    act(() => setLanguage("ko"));
    expect(part().textContent).toBe("main에 적용할 브랜치가 없습니다.아직 가져오지 않음가져오기");
  });

  it("says why there is no Fetch, and why nothing can be applied", async () => {
    const refused = { apply: MERGING, fetch: NO_REMOTE };
    await open(branches([branch("fix/day")], { refused }));
    expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
    expect(part().textContent).toContain("This repository has no remote.");
    expect(part().textContent).toContain("A merge is not finished in this folder.");
    // The preview still opens, and has no button to apply.
    await press(/^fix\/day/);
    await host.answer("branch.preview", preview("fix/day"));
    expect(screen.getByRole("group", { name: "Preview of fix/day" }).textContent).toContain(
      "src/a.ts",
    );
    expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
  });

  it("names no branch where none is checked out", async () => {
    const apply = { code: "git.refused.detached", args: {}, text: "Detached." };
    await open(branches([branch("fix/day")], { into: null, refused: { apply, fetch: null } }));
    expect(screen.getByRole("heading").textContent).toBe("Branches");
    expect(part().textContent).toContain("No branch is checked out in this folder.");
  });

  it("says nothing of a folder that is no repository", async () => {
    const none = { code: "git.refused.noRepository", args: {}, text: "No repository." };
    const { container } = await open(
      branches([], { into: null, refused: { apply: none, fetch: none } }),
    );
    expect(container.innerHTML).toBe("");
  });

  it("says why git could not tell, and asks again", async () => {
    render(<BranchList project={project} look="timeline" />);
    await host.answer("git.status", KNOWN);
    await host.refuse("git.branches", "git took too long.");
    expect(screen.getByRole("alert").textContent).toBe("git took too long.");
    await press("Try again");
    await host.answer("git.branches", branches([branch("fix/day")]));
    expect(rows()).toHaveLength(1);
  });

  it("leaves it to the line above when git cannot be asked at all", async () => {
    const { container } = render(<BranchList project={project} look="timeline" />);
    await host.stop("git.status", "git.refused.noGit");
    await host.stop("git.branches", "git.refused.noGit");
    expect(container.innerHTML).toBe("");
  });
});

describe("Fetch", () => {
  const at = new Date().setHours(14, 2, 0, 0);

  it("waits in its button, says what came of it, and asks for the list and the status", async () => {
    await open(branches([]));
    await press("Fetch");
    expect(host.sent("git.fetch")).toEqual([{ project }]);
    expect(host.changes("git.fetch")[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(button("Fetching…").getAttribute("aria-busy")).toBe("true");
    later();
    await press("Fetching…");
    expect(host.sent("git.fetch")).toHaveLength(1);
    const [lists, known] = [host.sent("git.branches").length, host.sent("git.status").length];
    await host.answer("git.fetch", { fetched: at, changed: 2 });
    expect(host.sent("git.branches")).toHaveLength(lists + 1);
    expect(host.sent("git.status")).toHaveLength(known + 1);
    // The list is asked for again, and the time is already the new one.
    expect(part().textContent).toContain("Fetched 14:022 branches changed");
    await host.answer("git.branches", branches([branch("fix/day")], { fetched: at }));
    expect(part().textContent).toContain("Fetched 14:022 branches changedFetch");
    act(() => setLanguage("ko"));
    expect(part().textContent).toContain("14:02에 가져옴브랜치 2개 변경됨가져오기");
  });

  it("says that nothing is new, and that one branch is", async () => {
    await open(branches([]));
    await press("Fetch");
    await host.answer("git.fetch", { fetched: at, changed: 0 });
    expect(part().textContent).toContain("Nothing new");
    later();
    await press("Fetch");
    expect(part().textContent).not.toContain("Nothing new");
    await host.answer("git.fetch", { fetched: at, changed: 1 });
    expect(part().textContent).toContain("1 branch changed");
  });

  it("says the sentence of a refusal, and is there for another try", async () => {
    await open(branches([branch("fix/day")]));
    await press("Fetch");
    await host.stop("git.fetch", "git.refused.unreachable", { remote: "origin", lines: "no host" });
    expect(screen.getByRole("alert").textContent).toBe("origin cannot be reached:no host");
    expect(rows()).toHaveLength(1);
    later();
    await press("Fetch");
    expect(screen.queryByRole("alert")).toBeNull();
    const [one, two] = host.changes("git.fetch");
    expect(two).not.toBe(one);
  });
});

it("asks again after what somebody else did in the project, and for no other project", async () => {
  await open(branches([]));
  const before = host.sent("git.branches").length;
  act(() => useRecorded.setState({ project: "another", changed: 5 }));
  expect(host.sent("git.branches")).toHaveLength(before);
  act(() => useRecorded.setState({ project, changed: 6 }));
  expect(host.sent("git.branches")).toHaveLength(before + 1);
});

it("opens one preview at a time, and the same one when the list is there again", async () => {
  const told = branches([branch("one"), branch("two")]);
  const first = await open(told);
  await press(/^one/);
  await host.answer("branch.preview", preview("one"));
  await press(/^two/);
  await host.answer("branch.preview", preview("two"));
  const open_ = () => screen.getAllByRole("group", { name: /^Preview of/ });
  expect(open_()).toHaveLength(1);
  expect(button(/^two/).getAttribute("aria-expanded")).toBe("true");
  expect(button(/^one/).getAttribute("aria-expanded")).toBe("false");
  first.unmount();
  render(<BranchList project={project} look="timeline" />);
  expect(within(open_()[0]!).getByRole("button", { name: "Apply to main" })).toBeTruthy();
  await press(/^two/);
  expect(screen.queryByRole("group", { name: /^Preview of/ })).toBeNull();
});

describe("what was applied", () => {
  const said = { into: "main", commit: "m", commits: 3, files: [], moreFiles: 0 };
  const came = (name: string, at: number): Came => ({
    ...{ row: branch(name), at },
    said: { ...said, branch: name, how: "merge" },
  });
  const names = (all: ReturnType<typeof entriesOf>) =>
    all.map(({ row, said }) => (said ? `${row.name}!` : row.name));

  it("stands where the branch stood, before and after the list is told anew", () => {
    const all = ["a", "b", "c"].map((name) => branch(name));
    expect(names(entriesOf(all, [came("b", 1)]))).toEqual(["a", "b!", "c"]);
    expect(names(entriesOf([all[0]!, all[2]!], [came("b", 1)]))).toEqual(["a", "b!", "c"]);
    expect(names(entriesOf([], [came("c", 2), came("b", 1)]))).toEqual(["b!", "c!"]);
  });

  it("is a branch like the others once it has a new commit", () => {
    const newer = branch("b", { commit: "c-later" });
    expect(names(entriesOf([branch("a"), newer], [came("b", 0)]))).toEqual(["a", "b"]);
  });
});
