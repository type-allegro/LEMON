// @vitest-environment jsdom
// Whether an isolated Run can start in the chosen folder (docs/extension.md sections 6.5, 7.5 and
// 14.7): the composer and the New Run form ask the host that holds the folder, say that they ask,
// and then offer the Run or say why not, in the same words.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Coded } from "../../src/shared/journal";
import type { FromWebview, SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { mountSession } from "./testHarness";

type Answer = NonNullable<SessionWindowState["runReady"]>[number]["answer"];

const refused = (code: string, text: string): Coded => ({ code, args: {}, text });
const NO_GIT = refused(
  "run.refused.notARepository",
  "This folder is not a git repository: a Run needs git.",
);
const NO_COMMIT = refused(
  "run.refused.noCommit",
  "This repository has no commit yet: commit once, then start the Run.",
);
const ASKING = "Asking desktop whether a Run can start in this folder…";

/** A session of desktop is selected; desktop has two folders. `answers` are those it gave so far. */
function onDesktop(answers: Record<string, Answer> = {}): SessionWindowState {
  const state = windowFixture();
  const selected = state.selected!;
  const folder = (id: string, root: string) => ({
    host: "desktop",
    workspace: { id, root, name: "expense-cli", seq: 4 },
  });
  return {
    ...state,
    hosts: [...state.hosts, { ...state.hosts[0]!, id: "desktop", label: "desktop" }],
    workspaces: [
      ...state.workspaces,
      folder("dw-1", "/home/ada/code/expense-cli"),
      folder("dw-2", "/home/ada/notes"),
    ],
    selected: {
      ...selected,
      host: "desktop",
      approvals: [],
      session: { ...selected.session, host: "desktop", workspace: "dw-1" },
    },
    runReady: Object.entries(answers).map(([workspace, answer]) => ({
      host: "desktop",
      workspace,
      answer,
    })),
  };
}

const asked = (posted: FromWebview[]) =>
  posted.flatMap((m) => (m.type === "runReady" ? [`${m.host} ${m.workspace}`] : []));
const starts = (posted: FromWebview[]) =>
  posted.filter((m) => m.type === "start" || m.type === "newRun");
const choice = () => screen.getByRole("radio", { name: "Isolated Run" }) as HTMLButtonElement;
const chosen = () => choice().getAttribute("aria-checked") === "true";
const pick = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
const form = () => screen.getByRole("form", { name: "New Run" });
const formStart = () => within(form()).getByRole("button", { name: "Start" }) as HTMLButtonElement;

describe("Isolated Run in the composer", () => {
  it("asks desktop about the folder of its session, and says so until the answer", () => {
    const view = mountSession(onDesktop());
    expect(asked(view.posted)).toEqual([]);
    view.key("newTask");
    expect(asked(view.posted)).toEqual(["desktop dw-1"]);
    expect(choice().disabled).toBe(true);
    expect(choice().title).toBe(ASKING);
    expect(document.body.textContent).toContain(
      `This folder: the agent edits ~/code/expense-cli on desktop directly. Isolated Run is off. ${ASKING}`,
    );
    view.update(onDesktop({ "dw-1": "yes" }));
    expect(choice().disabled).toBe(false);
    expect(choice().title).toBe("");
    expect(document.body.textContent).toContain("each agent works in its own worktree");
  });

  it("says why desktop cannot start a Run there, in the person's language", () => {
    const view = mountSession(onDesktop({ "dw-1": NO_GIT }));
    view.key("newTask");
    expect(choice().disabled).toBe(true);
    expect(choice().title).toBe(NO_GIT.text);
    expect(document.body.textContent).toContain(`Isolated Run is off. ${NO_GIT.text}`);
    view.update(onDesktop({ "dw-1": NO_COMMIT }));
    expect(choice().title).toBe(NO_COMMIT.text);
    view.language("ko");
    expect(document.body.textContent).toContain(
      "격리 실행은 선택할 수 없습니다. 이 저장소에는 아직 커밋이 없습니다.",
    );
  });

  it("asks about another folder when it is chosen, and again when the person comes back", () => {
    const view = mountSession(onDesktop({ "dw-1": "yes" }));
    view.key("newTask");
    pick("Folder", "dw-2");
    expect(asked(view.posted)).toEqual(["desktop dw-1", "desktop dw-2"]);
    view.update(onDesktop({ "dw-1": "yes", "dw-2": NO_GIT }));
    expect(choice().disabled).toBe(true);
    // Git came to the folder in a terminal: the page is in front again.
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(asked(view.posted).at(-1)).toBe("desktop dw-2");
    expect(asked(view.posted)).toHaveLength(3);
    view.update(onDesktop({ "dw-1": "yes", "dw-2": "yes" }));
    expect(choice().disabled).toBe(false);
  });

  it("stays chosen while another folder is asked about: Start opens the form and starts no agent", () => {
    const view = mountSession(onDesktop({ "dw-1": "yes" }));
    view.key("newTask");
    fireEvent.click(choice());
    pick("Folder", "dw-2");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Sort the notes." } });
    expect(chosen()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(starts(view.posted)).toEqual([]);
    expect(formStart().disabled).toBe(true);
    expect(within(form()).getByRole("status").textContent).toBe(ASKING);
  });

  it("never turns into This folder by itself: the form says why, and This folder is the person's", () => {
    const view = mountSession(onDesktop({ "dw-1": "yes" }));
    view.key("newTask");
    fireEvent.click(choice());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Sort the notes." } });
    // The answer changes as the person is about to press Start.
    view.update(onDesktop({ "dw-1": NO_GIT }));
    expect(chosen()).toBe(true);
    expect(document.querySelector(".session-composer")!.textContent).toContain(NO_GIT.text);
    view.key("send");
    expect(starts(view.posted)).toEqual([]);
    expect(within(form()).getByRole("status").textContent).toBe(NO_GIT.text);
    expect(formStart().disabled).toBe(true);

    fireEvent.click(within(form()).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("radio", { name: "This folder" }));
    expect(chosen()).toBe(false);
    expect(choice().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(starts(view.posted)).toMatchObject([
      { type: "start", mode: "direct", host: "desktop", workspace: "dw-1" },
    ]);
  });

  it("is on when desktop gave no answer: the start itself says what is wrong", () => {
    const view = mountSession(onDesktop({ "dw-1": "unknown" }));
    view.key("newTask");
    expect(choice().disabled).toBe(false);
  });

  it("asks nothing while desktop is away, and once it is back", () => {
    const away = onDesktop();
    away.hosts = away.hosts.map((item) =>
      item.id === "desktop" ? { ...item, state: "lost" } : item,
    );
    const view = mountSession(away);
    view.key("newTask");
    expect(asked(view.posted)).toEqual([]);
    view.update(onDesktop());
    expect(asked(view.posted)).toEqual(["desktop dw-1"]);
  });
});

describe("the New Run form", () => {
  it("asks about its folder, and Start is off with the reason", () => {
    const view = mountSession(onDesktop());
    view.signal({ type: "focus", target: "newRun" });
    fireEvent.change(within(form()).getByLabelText("Task"), { target: { value: "Sort them." } });
    expect(asked(view.posted)).toContain("desktop dw-1");
    expect(formStart().disabled).toBe(true);
    expect(within(form()).getByRole("status").textContent).toBe(ASKING);

    view.update(onDesktop({ "dw-1": NO_GIT }));
    expect(formStart().disabled).toBe(true);
    expect(within(form()).getByRole("status").textContent).toBe(NO_GIT.text);
    view.key("send");
    fireEvent.submit(form());
    expect(starts(view.posted)).toEqual([]);

    view.update(onDesktop({ "dw-1": "yes" }));
    expect(within(form()).queryByRole("status")).toBeNull();
    fireEvent.click(formStart());
    expect(starts(view.posted)).toMatchObject([{ host: "desktop", workspace: "dw-1" }]);
  });

  it("follows the folder and the computer chosen in it", () => {
    const view = mountSession(onDesktop({ "dw-1": "yes", "dw-2": NO_GIT }));
    view.signal({ type: "focus", target: "newRun" });
    fireEvent.change(within(form()).getByLabelText("Task"), { target: { value: "Sort them." } });
    expect(formStart().disabled).toBe(false);
    fireEvent.change(within(form()).getByLabelText("Folder"), { target: { value: "dw-2" } });
    expect(formStart().disabled).toBe(true);
    fireEvent.change(within(form()).getByLabelText("Host"), { target: { value: "local" } });
    expect(asked(view.posted).at(-1)).toBe("local expense-cli");
    expect(within(form()).getByRole("status").textContent).toBe(
      "Checking whether a Run can start in this folder…",
    );
  });
});
