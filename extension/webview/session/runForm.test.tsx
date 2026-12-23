// @vitest-environment jsdom
// The New Run form in the session window (docs/extension.md sections 6.5 and 14.7): `Isolated Run`
// and Start in the composer open the form in the composer's place, prefilled with the composer's
// text, agent, model and host, and start nothing; the form's Start posts `newRun` with every agent
// and the verify command; Cancel returns to the composer as it was; `lemon.newRun` opens the form
// with a `focus` of target `newRun`; a desktop whose link is down cannot be the host of a Start.
import { fireEvent, screen, within } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { FromWebview, HostView, SessionWindowState } from "../../src/shared/messages";
import { windowFixture } from "./fixture";
import { folderFor, foldersOn } from "./presentation";
import { mountSession } from "./testHarness";

const TASK = "CSV import breaks on 31.12.2025. Accept dd.mm.yyyy and yyyy-mm-dd.";

function desktopHost(state: HostView["state"], now: number): HostView {
  return {
    id: "desktop",
    label: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    state,
    rttMs: state === "connected" ? 23 : null,
    lostAt: state === "connected" ? null : now - 60_000,
    retryInMs: null,
    attempt: null,
    events: { received: 0, waiting: false, last: null },
    clockOffsetMs: 0,
  };
}

/**
 * The live window with no pending approval, the verify command of the workspace, and desktop with
 * its own workspace when `desktop` is given.
 */
function state(desktop?: HostView["state"]): SessionWindowState {
  const base = windowFixture();
  base.selected = { ...base.selected!, approvals: [] };
  base.runVerify = [{ host: "local", workspace: "expense-cli", command: "npm test" }];
  if (desktop) {
    base.hosts = [...base.hosts, desktopHost(desktop, base.now)];
    base.workspaces = [
      ...base.workspaces,
      {
        host: "desktop",
        workspace: { id: "dw-1", root: "/home/synthetic/expense-cli", name: "expense-cli", seq: 4 },
      },
    ];
  }
  return base;
}

type View = ReturnType<typeof mountSession>;

const form = () => screen.getByRole("form", { name: "New Run" });
const field = (label: string | RegExp, index = 0) =>
  within(form()).getAllByLabelText(label)[index] as HTMLInputElement | HTMLSelectElement;
const options = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);
const starts = (posted: FromWebview[]) =>
  posted.filter((m) => m.type === "start" || m.type === "newRun");

/** New task with Codex gpt-5.5-codex and Isolated Run, `text` typed, then Start. */
function openFromComposer(view: View, text = TASK) {
  view.key("newTask");
  fireEvent.change(screen.getByRole("combobox", { name: "Agent and model" }), {
    target: { value: "codex\ngpt-5.5-codex" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Isolated Run" }));
  if (text) fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
}

it("Isolated Run and Start open the New Run form with the composer's text, agent, model and host, and start nothing", () => {
  const view = mountSession(state());
  openFromComposer(view);
  expect(starts(view.posted)).toEqual([]);
  expect(field("Task").value).toBe(TASK);
  expect(field("Agent 1").value).toBe("codex");
  expect(field("Model").value).toBe("gpt-5.5-codex");
  // The verify command of the workspace (section 14.4), shown and editable.
  expect(field("Verify command").value).toBe("npm test");
  // The form is in the composer's place: no second Start, no composer text.
  expect(screen.queryByRole("radio", { name: "Isolated Run" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Start" })).toHaveLength(1);
});

it("Start in the form posts newRun with every agent, its extra instruction and the verify command, and empties the composer", () => {
  const view = mountSession(state());
  openFromComposer(view);
  const add = within(form()).getByRole("button", { name: "Add agent" });
  fireEvent.click(add);
  fireEvent.click(add);
  fireEvent.change(field("Extra instruction", 2), { target: { value: "Write the tests first." } });
  fireEvent.change(field("Verify command"), { target: { value: "npm run check" } });
  fireEvent.click(within(form()).getByRole("button", { name: "Start" }));
  expect(starts(view.posted)).toEqual([
    {
      type: "newRun",
      request: expect.any(String),
      host: "local",
      workspace: "expense-cli",
      task: TASK,
      agents: [
        { tool: "codex", model: "gpt-5.5-codex" },
        { tool: "claude-code" },
        { tool: "codex", extra: "Write the tests first." },
      ],
      verify: "npm run check",
    },
  ]);
  // The extension creates the Run and opens its tab; the composer is back, empty.
  expect(screen.queryByRole("form", { name: "New Run" })).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
});

it("Ctrl+Enter starts the Run from the form, as Start does", () => {
  const view = mountSession(state());
  openFromComposer(view);
  view.key("send");
  expect(starts(view.posted)).toEqual([
    {
      type: "newRun",
      request: expect.any(String),
      host: "local",
      workspace: "expense-cli",
      task: TASK,
      agents: [{ tool: "codex", model: "gpt-5.5-codex" }],
      verify: "npm test",
    },
  ]);
});

it("Cancel returns to the composer with its text, agent and Isolated Run kept, and posts nothing", () => {
  const view = mountSession(state());
  openFromComposer(view);
  fireEvent.click(within(form()).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("form", { name: "New Run" })).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(TASK);
  expect(screen.getByRole("radio", { name: "Isolated Run" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(
    (screen.getByRole("combobox", { name: "Agent and model" }) as HTMLSelectElement).value,
  ).toBe("codex\ngpt-5.5-codex");
  expect(starts(view.posted)).toEqual([]);
});

it("Start is off with an empty composer in Isolated Run as in This folder, and the form's Start until it has a task (N4-P2-13)", () => {
  const view = mountSession(state());
  openFromComposer(view, "");
  const composerStart = () => screen.getByRole("button", { name: "Start" }) as HTMLButtonElement;
  // Nothing opens: the composer stays, its Start off as on the start screens.
  expect(screen.queryByRole("form", { name: "New Run" })).toBeNull();
  expect(composerStart().disabled).toBe(true);
  view.key("send");
  expect(screen.queryByRole("form", { name: "New Run" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "This folder" }));
  expect(composerStart().disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Isolated Run" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: TASK } });
  expect(composerStart().disabled).toBe(false);
  // The form opened with the task: emptied, its Start is off, and a submit by key says why.
  fireEvent.click(composerStart());
  fireEvent.change(field("Task"), { target: { value: "" } });
  const start = within(form()).getByRole("button", { name: "Start" }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  fireEvent.submit(form());
  expect(within(form()).getByRole("alert").textContent).toBe("Write the task first.");
  expect(starts(view.posted)).toEqual([]);
});

it("the form is off while desktop's link is down and desktop is the chosen host", () => {
  const view = mountSession(state("lost"));
  openFromComposer(view);
  expect(field("Host").value).toBe("local");
  fireEvent.change(field("Host"), { target: { value: "desktop" } });
  const start = within(form()).getByRole("button", { name: "Start" }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  expect(within(form()).getByRole("status").textContent).toBe(
    "Desktop does not answer. Start is off until it is back; what you wrote stays here.",
  );
  view.key("send");
  fireEvent.submit(form());
  expect(starts(view.posted)).toEqual([]);
  // This computer is always there: Start is on again with the text kept.
  fireEvent.change(field("Host"), { target: { value: "local" } });
  expect(start.disabled).toBe(false);
  expect(field("Task").value).toBe(TASK);
});

it("a Run on desktop goes to desktop's workspace, whose verify command desktop detects", () => {
  const view = mountSession(state("connected"));
  openFromComposer(view);
  fireEvent.change(field("Host"), { target: { value: "desktop" } });
  expect(field("Verify command").value).toBe("");
  expect(field("Verify command").getAttribute("placeholder")).toBe(
    "Detected on desktop when the Run starts",
  );
  fireEvent.click(within(form()).getByRole("button", { name: "Start" }));
  expect(starts(view.posted)).toEqual([
    {
      type: "newRun",
      request: expect.any(String),
      host: "desktop",
      workspace: "dw-1",
      task: TASK,
      agents: [{ tool: "codex", model: "gpt-5.5-codex" }],
      verify: "",
    },
  ]);
});

describe("a home folder an older LEMON on desktop made a workspace of", () => {
  /** Desktop lists its workspaces by name: `ada`, the home folder, stands before the project. */
  const withHome = (root: string, project = true) => {
    const base = state("connected");
    base.workspaces = [
      ...base.workspaces.filter((item) => item.host === "local"),
      { host: "desktop", workspace: { id: "dw-home", root, name: "ada", seq: 1 } },
      ...(project ? base.workspaces.filter((item) => item.host === "desktop") : []),
    ];
    return base;
  };
  const runGoesTo = (base: SessionWindowState) => {
    const view = mountSession(base);
    openFromComposer(view);
    fireEvent.change(field("Host"), { target: { value: "desktop" } });
    fireEvent.click(within(form()).getByRole("button", { name: "Start" }));
    const [start] = starts(view.posted);
    view.unmount();
    return start && "workspace" in start ? start.workspace : null;
  };

  it("is never where a Run goes by itself while desktop has a project", () => {
    for (const root of [
      "/home/ada",
      "/Users/ada/",
      "C:\\Users\\ada",
      "/root",
      "/home",
      "C:\\",
      "/",
    ])
      expect(runGoesTo(withHome(root)), root).toBe("dw-1");
  });

  it("is where it goes when nothing else is there, and its host says what a Run needs", () => {
    expect(runGoesTo(withHome("/home/ada", false))).toBe("dw-home");
  });

  it("is not what a task beside a session goes to whose folder is not listed yet", () => {
    expect(folderFor(withHome("/home/ada"), "desktop", "dw-new")).toBe("dw-1");
  });

  it("can be chosen, after the projects", () => {
    const view = mountSession(withHome("/home/ada"));
    openFromComposer(view);
    fireEvent.change(field("Host"), { target: { value: "desktop" } });
    expect(options(field("Folder"))).toEqual(["~/expense-cli", "~"]);
    fireEvent.change(field("Folder"), { target: { value: "dw-home" } });
    expect(form().textContent).toContain("The Run goes to ~ on desktop.");
  });

  it("stays the folder of a session the person works on in it", () => {
    const base = withHome("/home/ada");
    base.selected = {
      ...base.selected!,
      host: "desktop",
      session: { ...base.selected!.session, workspace: "dw-home" },
    };
    const view = mountSession(base);
    view.signal({ type: "focus", target: "newRun" });
    fireEvent.change(field("Task"), { target: { value: TASK } });
    fireEvent.change(field("Host"), { target: { value: "desktop" } });
    fireEvent.click(within(form()).getByRole("button", { name: "Start" }));
    expect(starts(view.posted)[0]).toMatchObject({ host: "desktop", workspace: "dw-home" });
  });
});

describe("the folder a Run or a task goes to is said, and never the first by itself", () => {
  /** Desktop with two projects of one name, and no session of it selected. */
  const twoProjects = () => {
    const base = state("connected");
    base.workspaces.push({
      host: "desktop",
      workspace: {
        id: "dw-2",
        root: "/home/synthetic/old/expense-cli",
        name: "expense-cli",
        seq: 1,
      },
    });
    base.runVerify = [
      ...base.runVerify!,
      { host: "desktop", workspace: "dw-1", command: "npm test" },
      { host: "desktop", workspace: "dw-2", command: "make check" },
    ];
    return base;
  };
  const startButton = (inside: HTMLElement) =>
    within(inside).getByRole("button", { name: "Start" }) as HTMLButtonElement;

  it("the form says the folder and the computer when there is nothing to choose", () => {
    const view = mountSession(state("connected"));
    openFromComposer(view);
    expect(within(form()).queryByLabelText("Folder")).toBeNull();
    expect(form().textContent).toContain("The Run goes to expense-cli on this computer.");
    fireEvent.change(field("Host"), { target: { value: "desktop" } });
    expect(form().textContent).toContain("The Run goes to ~/expense-cli on desktop.");
  });

  it("the form asks which of two projects on desktop, and starts nothing before", () => {
    const view = mountSession(twoProjects());
    openFromComposer(view);
    fireEvent.change(field("Host"), { target: { value: "desktop" } });
    expect(options(field("Folder"))).toEqual([
      "Choose a folder",
      "~/expense-cli",
      "~/old/expense-cli",
    ]);
    expect(field("Folder").value).toBe("");
    expect(form().textContent).toContain("Choose the folder on desktop the Run goes to.");
    expect(startButton(form()).disabled).toBe(true);
    view.key("send");
    expect(starts(view.posted)).toEqual([]);

    fireEvent.change(field("Folder"), { target: { value: "dw-2" } });
    expect(form().textContent).toContain("The Run goes to ~/old/expense-cli on desktop.");
    // The verify command is the chosen folder's.
    expect(field("Verify command").value).toBe("make check");
    fireEvent.click(startButton(form()));
    expect(starts(view.posted)).toMatchObject([
      { host: "desktop", workspace: "dw-2", verify: "make check" },
    ]);
  });

  it("the form keeps the folder it named while another session is selected", () => {
    const base = twoProjects();
    base.selected = {
      ...base.selected!,
      host: "desktop",
      session: { ...base.selected!.session, workspace: "dw-2" },
    };
    const view = mountSession(base);
    view.signal({ type: "focus", target: "newRun" });
    expect(field("Folder").value).toBe("dw-2");
    view.update({
      ...base,
      selected: {
        ...base.selected,
        session: { ...base.selected.session, workspace: "dw-1" },
      },
    });
    expect(field("Folder").value).toBe("dw-2");
  });

  it("a new task on desktop says the folder, and asks when there is more than one", () => {
    const base = twoProjects();
    const view = mountSession(base);
    view.key("newTask");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: TASK } });
    fireEvent.change(screen.getByRole("combobox", { name: "Host" }), {
      target: { value: "desktop" },
    });
    const folder = () => screen.getByRole("combobox", { name: "Folder" }) as HTMLSelectElement;
    expect(folder().value).toBe("");
    expect(screen.getByRole("status").textContent).toBe(
      "Start is off: choose the folder on desktop for this task. What you type stays here.",
    );
    expect(startButton(document.body).disabled).toBe(true);
    view.key("send");
    expect(starts(view.posted)).toEqual([]);

    fireEvent.change(folder(), { target: { value: "dw-2" } });
    expect(document.body.textContent).toContain(
      "This folder: the agent edits ~/old/expense-cli on desktop directly.",
    );
    fireEvent.click(startButton(document.body));
    expect(starts(view.posted)).toMatchObject([{ host: "desktop", workspace: "dw-2" }]);
  });

  it("Isolated Run takes the folder chosen in the composer into the form", () => {
    const view = mountSession(twoProjects());
    view.key("newTask");
    fireEvent.change(screen.getByRole("combobox", { name: "Host" }), {
      target: { value: "desktop" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Folder" }), {
      target: { value: "dw-2" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Isolated Run" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: TASK } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(field("Folder").value).toBe("dw-2");
  });

  it("goes to the computer of the session the person moved to, as its button says", () => {
    const here = twoProjects();
    const there: SessionWindowState = {
      ...here,
      selected: {
        ...here.selected!,
        host: "desktop",
        session: { ...here.selected!.session, id: 900, host: "desktop", workspace: "dw-2" },
      },
    };
    const host = () => screen.getByRole("combobox", { name: "Host" }) as HTMLSelectElement;
    const view = mountSession(here);
    view.key("newTask");
    expect(host().value).toBe("local");
    view.update(there);
    expect(screen.getByRole("radio", { name: "New task on desktop" })).toBeTruthy();
    expect(host().value).toBe("desktop");
    view.update(here);
    expect(host().value).toBe("local");
    // The person's own choice stays while the state is read again, and beside another session here.
    fireEvent.change(host(), { target: { value: "desktop" } });
    const other = { ...here.selected!, session: { ...here.selected!.session, id: 901 } };
    view.update({ ...here, selected: other });
    expect(host().value).toBe("desktop");
    fireEvent.change(host(), { target: { value: "local" } });

    view.update(there);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: TASK } });
    fireEvent.click(startButton(document.body));
    expect(starts(view.posted)).toMatchObject([{ host: "desktop", workspace: "dw-2" }]);
  });

  it("a desktop that lists no folder is said, not this window's folder", () => {
    const base = state("connected");
    base.workspaces = base.workspaces.filter((item) => item.host === "local");
    const view = mountSession(base);
    view.key("newTask");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: TASK } });
    fireEvent.change(screen.getByRole("combobox", { name: "Host" }), {
      target: { value: "desktop" },
    });
    expect(startButton(document.body).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Start is off: desktop lists no folder yet. What you type stays here.",
    );
    expect(document.body.textContent).not.toContain("the agent edits expense-cli directly");
  });

  it("a window with two folders asks too", () => {
    const base = state();
    const opened = base.workspaces[0]!;
    base.workspaces = [
      opened,
      { ...opened, workspace: { ...opened.workspace, id: "site", name: "site" } },
    ];
    expect(folderFor(base, "local", undefined)).toBeUndefined();
    expect(folderFor(base, "local", "site")).toBe("site");
    expect(foldersOn(base, "local").map(({ label }) => label)).toEqual(["expense-cli", "site"]);
    // Two of one name are told apart by their paths.
    base.workspaces[1]!.workspace.name = opened.workspace.name;
    base.workspaces[1]!.workspace.root = "/work/other/expense-cli";
    expect(foldersOn(base, "local").map(({ label }) => label)).toEqual([
      opened.workspace.root,
      "/work/other/expense-cli",
    ]);
  });
});

it("lemon.newRun opens the form in the window with one Claude Code agent and the workspace's verify command", () => {
  const view = mountSession(state());
  view.signal({ type: "focus", target: "newRun" });
  expect(field("Task").value).toBe("");
  expect(field("Agent 1").value).toBe("claude-code");
  expect(field("Model").value).toBe("");
  expect(field("Verify command").value).toBe("npm test");
  // On the start screen too, where the composer is step 3.
  const start = state();
  start.selected = null;
  view.unmount();
  const second = mountSession(start);
  second.signal({ type: "focus", target: "newRun" });
  expect(field("Agent 1").value).toBe("claude-code");
});

it("a newRun focus that arrives before the page listens still opens the form", () => {
  // The window opens with the form (lemon.newRun with the window closed): the message can come
  // before the page subscribed.
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "focus", target: "newRun" } }),
    );
  });
  mountSession(state());
  expect(field("Agent 1").value).toBe("claude-code");
});
