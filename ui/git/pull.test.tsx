// @vitest-environment jsdom
// The push that needs the commits of the remote first (`Pull and push`), and the choice of a remote
// for a branch that follows none.
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitStatus } from "../../shared/app.ts";
import { setLanguage } from "../l10n/index.ts";
import { useRecorded } from "../pro/data/recorded.ts";
import { usePro } from "../pro/state.ts";
import { PushLine } from "./index.ts";
import { later, preview, status, useHost } from "./testing.ts";

const host = useHost();
const TARGET = { remote: "origin", branch: "main", follows: true, ahead: 2, behind: 3 };
const BEHIND = status({ target: TARGET });
const CAME = {
  ...{ branch: "origin/main", into: "main", how: "merge", commit: "m", commits: 3 },
  ...{ files: [], moreFiles: 0 },
};
const PUSHED = { remote: "origin", branch: "main", commits: 3 };

let count = 0;
let project = "";
beforeEach(() => {
  project = `pull${count++}`;
  usePro.setState({ dialog: null });
});
afterEach(() => setLanguage("en"));

async function open(known: GitStatus, isQuiet = false) {
  const view = render(<PushLine project={project} look="timeline" isQuiet={isQuiet} />);
  await host.answer("git.status", known);
  return view;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => act(async () => button(name).click());
const says = () => screen.queryByRole("group", { name: /^(Push|푸시)$/ })?.textContent;
/** The push after a pull is no second press of a double click, and waits until it cannot be one. */
const pushes = async (times = 1) => {
  later();
  await act(() => vi.waitFor(() => expect(host.sent("git.push")).toHaveLength(times)));
};
const type = (label: string, value: string) =>
  act(async () => {
    const field = screen.getByLabelText<HTMLInputElement>(label);
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("Pull and push", () => {
  it("pulls, pushes, and says at each step which of the two it is at", async () => {
    await open(BEHIND);
    expect(says()).toBe(
      "origin/main has 3 commits that this folder does not have.LEMON brings them into main first, then pushes.Pull and push",
    );
    await press("Pull and push");
    expect(host.sent("git.pull")).toEqual([{ project }]);
    expect(button("Pulling…").getAttribute("aria-busy")).toBe("true");
    await press("Pulling…");
    expect(host.sent("git.push")).toEqual([]);
    await host.answer("git.pull", CAME);
    expect(says()).toBe("3 commits came into mainPushing…");
    await pushes();
    expect(host.sent("git.pull")).toHaveLength(1);
    expect(host.sent("git.push")).toEqual([{ project }]);
    const [pull, push] = [host.changes("git.pull")[0], host.changes("git.push")[0]];
    expect(pull).toMatch(/^[0-9a-f-]{36}$/);
    expect(push).toMatch(/^[0-9a-f-]{36}$/);
    expect(push).not.toBe(pull);
    await host.answer("git.push", PUSHED);
    expect(says()).toBe("3 commits came into mainPushed to origin/main");
    await host.answer("git.status", status({ target: { ...TARGET, ahead: 0, behind: 0 } }));
    expect(says()).toBe("3 commits came into mainPushed to origin/main");
  });

  it("is said in Korean", async () => {
    setLanguage("ko");
    await open(BEHIND);
    expect(says()).toBe(
      "origin/main에 이 폴더에 없는 커밋이 3개 있습니다.먼저 main 브랜치로 가져온 뒤 푸시합니다.풀하고 푸시",
    );
    await press("풀하고 푸시");
    expect(button("풀하는 중…")).toBeTruthy();
    await host.answer("git.pull", { ...CAME, commits: 1 });
    expect(says()).toBe("커밋 1개가 main 브랜치에 들어왔습니다푸시하는 중…");
    await pushes();
    await host.answer("git.push", PUSHED);
    expect(says()).toBe("커밋 1개가 main 브랜치에 들어왔습니다origin/main에 푸시했습니다");
  });

  it("is there after a push that the remote refused for its newer commits", async () => {
    await open(status({ target: { ...TARGET, behind: 0 } }));
    await press("Push 2 commits to origin/main");
    later();
    await press("Push");
    const args = { remote: "origin", branch: "main" };
    await host.stop("git.push", "git.refused.remoteAhead", args);
    expect(says()).toMatch(/^origin\/main has commits that this folder does not have\./);
    expect(screen.queryByRole("alert")).toBeNull();
    later();
    await press("Pull and push");
    await host.answer("git.pull", CAME);
    await pushes(2);
    await host.answer("git.push", PUSHED);
    expect(says()).toBe("3 commits came into mainPushed to origin/main");
  });

  it("stands in a quiet place too, also with nothing of its own to push", async () => {
    await open(status({ target: { ...TARGET, ahead: 0, behind: 1 } }), true);
    expect(says()).toMatch(
      /^origin\/main has 1 commit that this folder does not have\.LEMON brings it into main first/,
    );
    await press("Pull and push");
    await host.answer("git.pull", { ...CAME, how: "forward", commits: 1 });
    await pushes();
    await host.answer("git.push", { ...PUSHED, commits: 0 });
    expect(says()).toBe("1 commit came into mainNo commits to push to origin/main");
  });

  it("says nothing of commits when the pull found none", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.answer("git.pull", { ...CAME, how: "none", commits: 0 });
    await pushes();
    await host.answer("git.push", PUSHED);
    expect(says()).toBe("Pushed to origin/main");
  });

  it("asks for the name and the e-mail of a merge commit before the pull, and gives both", async () => {
    await open({ ...BEHIND, name: null, email: null });
    expect(button("Pull and push")).toHaveProperty("disabled", true);
    // A person who hears the button is told why it is off: the note of the two fields.
    expect(button("Pull and push").getAttribute("aria-description")).toMatch(/^git has no name/);
    await type("Name", "One");
    await type("E-mail", "one@example.com");
    expect(button("Pull and push").getAttribute("aria-description")).toBeNull();
    await press("Pull and push");
    expect(host.sent("git.pull")).toEqual([{ project, name: "One", email: "one@example.com" }]);
  });

  it("does not ask for them where the branch only moves forward", async () => {
    const target = { ...TARGET, ahead: 0 };
    await open(status({ target, name: null, email: null }));
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(button("Pull and push")).toHaveProperty("disabled", false);
  });

  it("asks for them when the pull was refused for want of them, and pushes nothing", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.stop("git.pull", "branch.refused.identity");
    expect(screen.queryByRole("alert")).toBeNull();
    await type("Name", "One");
    await type("E-mail", "one@example.com");
    later();
    await press("Pull and push");
    expect(host.sent("git.pull")[1]).toEqual({ project, name: "One", email: "one@example.com" });
    expect(host.sent("git.push")).toEqual([]);
  });

  it("says any other refusal of the pull as its sentence, and pushes nothing", async () => {
    await open(BEHIND);
    await press("Pull and push");
    const args = { remote: "origin", lines: "no host" };
    await host.stop("git.pull", "git.refused.unreachable", args);
    expect(screen.getByRole("alert").textContent).toBe("origin cannot be reached:no host");
    expect(button("Pull and push")).toHaveProperty("disabled", false);
    later();
    expect(host.sent("git.push")).toEqual([]);
  });

  it("names what came in with the push after it alone: a later commit has its own line", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.answer("git.pull", CAME);
    await pushes();
    await host.answer("git.push", PUSHED);
    await host.answer("git.status", status({ target: { ...TARGET, ahead: 0, behind: 0 } }));
    expect(says()).toBe("3 commits came into mainPushed to origin/main");
    // An agent commits afterwards. What came in then went to the remote with that push.
    act(() => useRecorded.setState({ project, changed: 1 }));
    await host.answer("git.status", status({ target: { ...TARGET, ahead: 1, behind: 0 } }));
    expect(says()).toBe("Push 1 commit to origin/main");
  });

  it("says why the push after the pull was refused, below what came in", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.answer("git.pull", CAME);
    await pushes();
    await host.stop("git.push", "git.refused.remoteDenied", { remote: "origin", lines: "no" });
    await host.answer("git.status", status({ target: { ...TARGET, ahead: 3, behind: 0 } }));
    expect(says()).toBe(
      "3 commits came into mainorigin did not accept the push:noPush 3 commits to origin/main",
    );
  });
});

describe("a pull that ends in a conflict", () => {
  const ARGS = { branch: "origin/main", into: "main", paths: "src/a.ts, …" };
  const CLASH = preview("origin/main", { how: "merge", conflicts: ["src/a.ts", "src/b.ts"] });

  it("shows all files of the branch that the refusal names, and pushes nothing", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.stop("git.pull", "branch.refused.conflicts", ARGS);
    expect(host.sent("branch.preview")).toEqual([{ project, branch: "origin/main" }]);
    await host.answer("branch.preview", CLASH);
    expect(says()).toBe(
      "origin/main and main changed the same lines in these files:src/a.tssrc/b.tsNothing was changed, and nothing was pushed.Start a task for it",
    );
    later();
    expect(host.sent("git.push")).toEqual([]);
    await press("Start a task for it");
    expect(usePro.getState().dialog).toMatchObject({
      words: expect.stringMatching(/^Merge origin\/main into main .*- src\/a\.ts\n- src\/b\.ts$/s),
    });
  });

  it("is over once the branch has nothing new any more", async () => {
    await open(BEHIND);
    await press("Pull and push");
    await host.stop("git.pull", "branch.refused.conflicts", ARGS);
    await host.answer("branch.preview", CLASH);
    await host.answer("git.status", BEHIND);
    expect(screen.getByRole("group", { name: "Conflict" })).toBeTruthy();
    act(() => useRecorded.setState({ project, changed: 1 }));
    await host.stop("branch.preview", "branch.refused.nothingNew", ARGS);
    await host.answer("git.status", status({ target: { ...TARGET, behind: 0 } }));
    expect(says()).toBe("Push 2 commits to origin/main");
  });
});

describe("the choice of a remote", () => {
  const why = { code: "git.refused.severalRemotes", args: {}, text: "Several remotes." };
  const SEVERAL = status({
    ...{ target: null, remotes: ["origin", "upstream"] },
    refused: { commit: null, push: why },
  });
  const choose = async (name: string) => {
    await act(async () => {
      button(/^Remote: /).focus();
      button(/^Remote: /).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    await act(async () => screen.getByRole("menuitemcheckbox", { name }).click());
  };

  it("has the first one chosen, and the push goes to it", async () => {
    await open(SEVERAL);
    expect(says()).toBe(
      "main follows no branch of a remote yet. From this push on it follows its branch on the remote you choose.originPush to origin",
    );
    await press("Push to origin");
    expect(host.sent("git.push")).toEqual([{ project, remote: "origin" }]);
    expect(button("Pushing…")).toBeTruthy();
    await host.answer("git.push", PUSHED);
    expect(says()).toBe("Pushed to origin/main");
    // From then on it is a branch that follows one.
    const { remotes: _, ...now } = status({ target: { ...TARGET, behind: 0 } });
    await host.answer("git.status", now);
    expect(says()).toBe("Push 2 commits to origin/main");
  });

  it("sends the one that was chosen, in Korean", async () => {
    setLanguage("ko");
    await open(SEVERAL, true);
    expect(button("원격 저장소: origin")).toBeTruthy();
    act(() => setLanguage("en"));
    await choose("upstream");
    expect(says()).toMatch(/upstreamPush to upstream$/);
    await press("Push to upstream");
    expect(host.sent("git.push")).toEqual([{ project, remote: "upstream" }]);
  });

  it("gives the remote to the pull too, when it has commits that are not here", async () => {
    await open(SEVERAL);
    await choose("upstream");
    await press("Push to upstream");
    const args = { remote: "upstream", branch: "main" };
    await host.stop("git.push", "git.refused.remoteAhead", args);
    expect(says()).toMatch(/^upstream\/main has commits that this folder does not have\./);
    // Another remote may not have them.
    await choose("origin");
    expect(button("Push to origin")).toBeTruthy();
    await choose("upstream");
    later();
    await press("Pull and push");
    expect(host.sent("git.pull")).toEqual([{ project, remote: "upstream" }]);
    await host.answer("git.pull", { ...CAME, branch: "upstream/main" });
    await pushes(2);
    expect(host.sent("git.push")[1]).toEqual({ project, remote: "upstream" });
    await host.answer("git.push", { ...PUSHED, remote: "upstream" });
    expect(says()).toBe("3 commits came into mainPushed to upstream/main");
  });

  it("stays with the reason of a refused push", async () => {
    await open(SEVERAL);
    await press("Push to origin");
    await host.stop("git.push", "git.refused.remoteDenied", { remote: "origin", lines: "no" });
    expect(screen.getByRole("alert").textContent).toBe("origin did not accept the push:no");
    expect(button("Push to origin")).toBeTruthy();
  });

  it("is not there with an older host, which only says why", async () => {
    const { remotes: _, ...older } = SEVERAL;
    const { container } = await open(older);
    expect(container.querySelector("[data-form]")?.getAttribute("data-form")).toBe("nowhere");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
