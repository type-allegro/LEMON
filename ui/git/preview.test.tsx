// @vitest-environment jsdom
// The preview of a branch and `Apply to <branch>`: what is sent, and what stands there after each
// answer.
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BranchPreview, Call, GitStatus } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { usePro } from "../pro/state.ts";
import { useData } from "../state/data.ts";
import { BranchList } from "./index.ts";
import { branch, branches, later, preview, status, useHost } from "./testing.ts";

const host = useHost();
const TARGET = { remote: "origin", branch: "main", follows: true, ahead: 0, behind: 0 };
const KNOWN = status({ target: TARGET });
const MERGE: Partial<BranchPreview> = { how: "merge" };
const DONE = { branch: "topic", into: "main", commit: "m", commits: 3, files: [], moreFiles: 0 };

let count = 0;
let project = "";
beforeEach(() => {
  project = `preview${count++}`;
  useData.setState({ calls: [] });
  usePro.setState({ dialog: null });
});
afterEach(() => setLanguage("en"));

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => act(async () => button(name).click());
const card = () => screen.getByRole("group", { name: /^(Preview of topic|topic 미리 보기)$/ });
const says = () => card().textContent;
const lists = (name: string) =>
  within(within(card()).getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((one) => one.textContent);

async function open(
  change: Partial<BranchPreview> = {},
  known: Partial<GitStatus> = {},
  row = branch("topic"),
) {
  render(<BranchList project={project} look="timeline" />);
  await host.answer("git.status", { ...KNOWN, ...known });
  await host.answer("git.branches", branches([row, branch("other")]));
  await press(/^topic/);
  await host.answer("branch.preview", preview("topic", change));
}

describe("the preview", () => {
  it("shows the commits, the files with their lines, and what a forward move does", async () => {
    const at = new Date().setHours(9, 5, 0, 0);
    await open({
      commits: [
        { commit: "c2", title: "Sort by date", author: "Codex", at },
        { commit: "c1", title: "Read the date", author: "One", at },
      ],
      files: [
        { path: "src/a.ts", status: "modified", added: 4, removed: 1 },
        { path: "src/b.ts", status: "added", added: 9, removed: 0 },
        { path: "src/c.ts", status: "deleted", added: 0, removed: 7 },
        { path: "src/d.ts", status: "renamed", added: 0, removed: 0 },
        { path: "logo.png", status: "modified", added: 0, removed: 0 },
      ],
    });
    expect(host.sent("branch.preview")).toEqual([{ project, branch: "topic" }]);
    expect(lists("New commits")).toEqual(["Sort by dateCodex09:05", "Read the dateOne09:05"]);
    expect(lists("Files it changes")).toEqual([
      "src/a.ts+4−1",
      "src/b.tsadded+9",
      "src/c.tsdeleted−7",
      "src/d.tsrenamed",
      "logo.pngchanged",
    ]);
    expect(says()).toContain(
      "Applying adds these 2 commits to main as they are, and the files in the folder change with them.",
    );
    // Looking at it sends nothing that changes.
    expect(host.sent("branch.apply")).toEqual([]);
  });

  it("says that a merge commit is made in the name of the person, in both languages", async () => {
    await open(MERGE);
    expect(says()).toContain(
      "Applying adds this commit to main, and a merge commit in your name that joins the two branches.",
    );
    act(() => setLanguage("ko"));
    expect(says()).toContain(
      "적용하면 이 커밋 1개와 두 브랜치의 병합 커밋이 main 브랜치에 들어갑니다.",
    );
    expect(button("main에 적용")).toBeTruthy();
  });

  it("counts the commits and the files that the host left out", async () => {
    const files = Array.from({ length: 101 }, (_, i) => ({
      ...{ path: `src/${i}.ts`, status: "modified" as const, added: 1, removed: 0 },
    }));
    await open({ files, moreCommits: 7, moreFiles: 60 });
    expect(says()).toContain("Applying adds these 8 commits to main");
    expect(says()).toContain("7 more commits are not listed");
    expect(lists("Files it changes")).toHaveLength(100);
    expect(says()).not.toContain("more files are not listed");
    await press("Show 1 more");
    expect(lists("Files it changes")).toHaveLength(101);
    expect(says()).toContain("60 more files are not listed");
  });

  it("turns the button off with the reason of the host", async () => {
    const args = { paths: "src/a.ts" };
    await open({ refused: { code: "branch.refused.changed", args, text: "Not committed." } });
    expect(says()).toContain("These files have changes that are not committed: src/a.ts.");
    expect(button("Apply to main")).toHaveProperty("disabled", true);
  });

  it("is asked again when the row is opened again, and sends nothing before it has the answer", async () => {
    await open();
    await press(/^topic/);
    await press(/^topic/);
    expect(host.sent("branch.preview")).toHaveLength(2);
    later();
    await press("Apply to main");
    expect(host.sent("branch.apply")).toEqual([]);
    await host.answer("branch.preview", preview("topic", { digest: "d-2" }));
    await press("Apply to main");
    expect(host.sent("branch.apply")).toEqual([{ project, branch: "topic", digest: "d-2" }]);
  });

  it("says why there is none, and asks again", async () => {
    render(<BranchList project={project} look="timeline" />);
    await host.answer("git.status", KNOWN);
    await host.answer("git.branches", branches([branch("topic")]));
    await press(/^topic/);
    await host.stop("branch.preview", "branch.refused.unknown", { branch: "topic" });
    expect(screen.getByRole("alert").textContent).toBe("This repository has no branch topic.");
    await press("Try again");
    await host.answer("branch.preview", preview("topic"));
    expect(button("Apply to main")).toBeTruthy();
  });
});

describe("Apply", () => {
  it("sends the preview once, waits, and says what came in where the branch stood", async () => {
    await open();
    await press("Apply to main");
    expect(host.sent("branch.apply")).toEqual([{ project, branch: "topic", digest: "d-topic" }]);
    expect(host.changes("branch.apply")[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(button("Applying…").getAttribute("aria-busy")).toBe("true");
    // Nothing else of the list can be pressed meanwhile.
    later();
    expect(button("Fetch")).toHaveProperty("disabled", true);
    expect(button(/^other/).getAttribute("aria-disabled")).toBe("true");
    await press(/^other/);
    await press("Applying…");
    expect(host.sent("branch.apply")).toHaveLength(1);
    expect(card()).toBeTruthy();
    const [asked, known] = [host.sent("git.branches").length, host.sent("git.status").length];
    await host.answer("branch.apply", { ...DONE, how: "forward" });
    expect(host.sent("git.branches")).toHaveLength(asked + 1);
    expect(host.sent("git.status")).toHaveLength(known + 1);
    const row = () => screen.getAllByRole("listitem")[0]!.textContent;
    expect(row()).toBe("topicmain moved forward by 3 commits");
    await host.answer("git.branches", branches([branch("other")]));
    expect(row()).toBe("topicmain moved forward by 3 commits");
    act(() => setLanguage("ko"));
    expect(row()).toBe("topicmain 브랜치가 커밋 3개만큼 앞으로 이동했습니다");
  });

  it("says after a merge how many commits came in", async () => {
    await open(MERGE);
    await press("Apply to main");
    await host.answer("branch.apply", { ...DONE, how: "merge" });
    const row = () => screen.getAllByRole("listitem")[0]!.textContent;
    expect(row()).toBe("topic3 commits came into main");
    act(() => setLanguage("ko"));
    expect(row()).toBe("topic커밋 3개가 main 브랜치에 들어왔습니다");
  });

  it("loads the preview again when a branch moved, says so, and sends the new one", async () => {
    await open();
    await press("Apply to main");
    await host.stop("branch.apply", "branch.refused.moved", { branch: "topic", into: "main" });
    // The old preview can be sent no more, and nobody is told of another before it is there.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(button("Apply to main").getAttribute("aria-disabled")).toBe("true");
    later();
    await press("Apply to main");
    expect(host.sent("branch.apply")).toHaveLength(1);
    expect(host.sent("branch.preview")).toHaveLength(2);
    await host.answer("branch.preview", preview("topic", { digest: "d-2" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "A branch changed since the preview. This is how it is now.",
    );
    await press("Apply to main");
    expect(host.sent("branch.apply")[1]).toEqual({ project, branch: "topic", digest: "d-2" });
    const [one, two] = host.changes("branch.apply");
    expect(two).not.toBe(one);
  });

  it("says every other refusal as its sentence, until the row is opened again", async () => {
    await open();
    await press("Apply to main");
    await host.stop("branch.apply", "branch.refused.hook", { lines: "lint failed" });
    await host.answer("branch.preview", preview("topic"));
    expect(screen.getByRole("alert").textContent).toBe(
      "A hook of this repository stopped the merge:lint failed",
    );
    await press(/^topic/);
    await press(/^topic/);
    await host.answer("branch.preview", preview("topic"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks once more where an agent works, and not at the second press of a double click", async () => {
    const call = { id: "codex/1", title: "Sort the list", state: "working" } as Call;
    useData.setState({ calls: [call] });
    const worktree = { path: "/copies/1", call: "codex/1", run: null };
    await open({}, {}, branch("topic", { worktree }));
    await press("Apply to main");
    await press("Apply to main");
    expect(host.sent("branch.apply")).toEqual([]);
    expect(says()).toContain(
      "The agent on topic is still working. Apply the commits it has now to main?",
    );
    await press("Cancel");
    expect(says()).not.toContain("is still working");
    await press("Apply to main");
    later();
    await press("Apply to main");
    expect(host.sent("branch.apply")).toHaveLength(1);
    await host.answer("branch.apply", { ...DONE, how: "forward" });
    expect(screen.queryByRole("group", { name: "Preview of topic" })).toBeNull();
  });
});

describe("who makes the merge commit", () => {
  const NOBODY = { name: null, email: null };
  const type = (label: string, value: string) =>
    act(async () => {
      const field = screen.getByLabelText<HTMLInputElement>(label);
      const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
      set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("is asked before a merge where git has no name, and goes with it", async () => {
    await open(MERGE, NOBODY);
    expect(button("Apply to main")).toHaveProperty("disabled", true);
    expect(button("Apply to main").getAttribute("aria-description")).toMatch(/^git has no name/);
    await type("Name", "One");
    await type("E-mail", "one@example.com");
    expect(button("Apply to main").getAttribute("aria-description")).toBeNull();
    await press("Apply to main");
    expect(host.sent("branch.apply")).toEqual([
      { project, branch: "topic", digest: "d-topic", name: "One", email: "one@example.com" },
    ]);
  });

  it("is not asked for a branch that only moves forward", async () => {
    await open({}, NOBODY);
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(button("Apply to main")).toHaveProperty("disabled", false);
  });

  it("is asked where the preview says that git has none, and no reason turns the button off", async () => {
    const refused = { code: "branch.refused.identity", args: {}, text: "git has no name." };
    await open({ ...MERGE, refused });
    expect(says()).not.toContain("git has no name.");
    await type("Name", "One");
    await type("E-mail", "one@example.com");
    expect(button("Apply to main")).toHaveProperty("disabled", false);
  });

  it("is asked after the refusal for want of it", async () => {
    await open(MERGE);
    expect(screen.queryByLabelText("Name")).toBeNull();
    await press("Apply to main");
    await host.stop("branch.apply", "branch.refused.identity");
    await host.answer("branch.preview", preview("topic", MERGE));
    expect(screen.queryByRole("alert")).toBeNull();
    await type("Name", "One");
    await type("E-mail", "one@example.com");
    later();
    await press("Apply to main");
    expect(host.sent("branch.apply")[1]).toMatchObject({ name: "One", email: "one@example.com" });
  });
});

describe("a conflict", () => {
  const conflicts = ["src/a.ts", "src/b.ts"];

  it("stands in the place of the button, and starts a task with the names and the files", async () => {
    await open({ ...MERGE, conflicts });
    expect(screen.queryByRole("button", { name: /^Apply/ })).toBeNull();
    const conflict = screen.getByRole("group", { name: "Conflict" });
    expect(conflict.textContent).toBe(
      "topic and main changed the same lines in these files:src/a.tssrc/b.tsNothing was changed.Start a task for it",
    );
    const before = host.bridge.asked.length;
    await press("Start a task for it");
    expect(usePro.getState().dialog).toEqual({
      kind: "task",
      words:
        "Merge topic into main and resolve the conflicts.\n\nBoth branches changed the same lines in these files:\n- src/a.ts\n- src/b.ts",
    });
    expect(host.bridge.asked).toHaveLength(before);
  });

  it("comes from a refusal too, with all of its files once the preview has them", async () => {
    await open(MERGE);
    await press("Apply to main");
    const args = { branch: "topic", into: "main", paths: "src/a.ts, …" };
    await host.stop("branch.apply", "branch.refused.conflicts", args);
    await host.answer("branch.preview", preview("topic", { ...MERGE, conflicts }));
    expect(screen.getByRole("group", { name: "Conflict" }).textContent).toContain(
      "src/a.tssrc/b.ts",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("begins the task in the language of the window", async () => {
    await open({ ...MERGE, conflicts });
    act(() => setLanguage("ko"));
    await press("충돌을 해결할 작업 시작");
    expect(usePro.getState().dialog).toMatchObject({
      words:
        "topic 브랜치를 main 브랜치에 병합하고 충돌을 해결해 주세요.\n\n두 브랜치가 같은 줄을 변경한 파일:\n- src/a.ts\n- src/b.ts",
    });
  });
});
