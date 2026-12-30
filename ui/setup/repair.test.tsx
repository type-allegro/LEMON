// @vitest-environment jsdom
// The files that Connect could not write, in the first setup (docs/desktop.md 4.8 and chapter 13): what
// each button asks for, what the step shows meanwhile and after it, and where the focus goes.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, AgentState, ConnectResult, Reply } from "../../shared/bridge.ts";
import { useConnecting } from "../settings/agents/connecting.ts";
import { useOpened } from "../settings/agents/opened.ts";
import { useShell } from "../state/shell.ts";
import { fakeBridge, settle } from "../state/testing.ts";
import { Agents } from "./Agents.tsx";

type Failed = ConnectResult["failed"];

const agents = (connected: AgentState["connected"]): AgentState[] =>
  (["claude-code", "codex", "cursor"] as const).map((agent) => ({
    ...{ agent, version: "1.0.0", signedIn: "yes", connected, folders: [], trust: "ok" },
  }));
const CLAUDE: Failed[number] = {
  ...{ agent: "claude-code", path: "~/.claude/settings.json" },
  ...{ reason: "It is busy.", repair: "again" },
};
const TOML: Failed[number] = {
  ...{ agent: "codex", path: "~/.codex/config.toml" },
  ...{ reason: "LEMON cannot read this file.", repair: "open", line: 2 },
};
const HOOKS: Failed[number] = {
  ...{ agent: "codex", path: "~/.codex/hooks.json" },
  ...{ reason: "It is read-only.", repair: "writable" },
};
const SKILL: Failed[number] = {
  ...{ agent: "cursor", path: "~/.cursor/skills/lemon/SKILL.md" },
  ...{ reason: "It is a link." },
};
const ALL = [CLAUDE, TOML, HOOKS, SKILL];

let open: { action: Action; answer: (reply: Reply) => void }[];
/** What the page asked the main process to keep. */
let kept: Extract<Action, { do: "settings" }>["change"][];
const ok = (result: unknown): Reply => ({ ok: true, result });
const no = (kind: string, message: string): Reply => ({
  ...{ ok: false, error: { kind, message, code: null } },
});
const wrote = (failed: Failed, connected: AgentState["connected"] = "part") =>
  ok({ agents: agents(connected), failed });
const asked = () => open.map(({ action }) => action).filter(({ do: what }) => what !== "agents");
/** Answers the last thing that was asked, which has to be this. */
const answer = async (what: Action["do"], reply: Reply) => {
  const last = open.at(-1);
  expect(last?.action.do).toBe(what);
  await act(async () => {
    last?.answer(reply);
    await settle();
  });
};

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string) =>
  act(async () => {
    button(name).focus();
    fireEvent.click(button(name));
    await settle();
  });
const lines = () => screen.queryAllByRole("listitem").filter((one) => one.querySelector("p"));
const focused = () =>
  document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox");

const onBack = vi.fn();
/** The step after `Connect and open`, which could not write these files. */
const begin = async (failed: Failed) => {
  render(<Agents onBack={onBack} />);
  await act(settle);
  await press("Connect and open");
  await answer("connect", wrote(failed));
};
const TEXT = "a = 1\nb =\n";
const openIt = async () => {
  await press(`Open it: ${TOML.path}`);
  await answer("agentFile", ok({ text: TEXT, hash: "h1" }));
};
const type = async (text = "a = 1\nb = 2\n") => {
  await press("Edit");
  await answer("agentFile", ok({ text: TEXT, hash: "h2" }));
  fireEvent.change(field(), { target: { value: text } });
};

beforeEach(() => {
  open = [];
  kept = [];
  window.lemonade = {
    ...fakeBridge(),
    act: (action) => {
      if (action.do !== "settings")
        return new Promise<Reply>((answer) => open.push({ action, answer }));
      kept.push(action.change);
      return Promise.resolve(ok(null));
    },
  };
  Element.prototype.scrollIntoView = vi.fn();
  onBack.mockClear();
  useOpened.setState({ file: null, left: null });
  useConnecting.setState(useConnecting.getInitialState(), true);
  useShell.setState({ agents: agents("no") });
});
afterEach(cleanup);

describe("a file that could not be written", () => {
  it("has the button that repairs it, and its reason alone where nothing does", async () => {
    await begin(ALL);
    const buttons = lines().map((line) => within(line).queryByRole("button")?.textContent ?? null);
    expect(buttons).toEqual(["Try again", "Open it", "Make it writable", null]);
    expect(lines()[1]?.textContent).toContain("LEMON cannot read this file. Line 2.");
    expect(lines()[3]?.textContent).toContain("It is a link.");
  });

  it("is tried again for its agent, and the step waits with it", async () => {
    await begin(ALL);
    await press(`Make it writable: ${HOOKS.path}`);
    expect(asked().at(-1)).toEqual({ do: "writable", agent: "codex", path: HOOKS.path });
    expect(lines()).toHaveLength(4);
    expect(button(`Make it writable: ${HOOKS.path}`).getAttribute("aria-busy")).toBe("true");
    for (const name of [`Open it: ${TOML.path}`, "Back", "Try again", "Open LEMON"])
      expect(button(name).disabled, name).toBe(true);
    expect(screen.queryByText("Connecting…")).toBeNull();
    await answer("writable", wrote([TOML]));
    expect(lines().map((line) => line.querySelector("code")?.textContent)).toEqual([
      ...[CLAUDE.path, TOML.path, SKILL.path],
    ]);
  });

  it("stays at its place with the new reason when it fails again", async () => {
    await begin(ALL);
    await press(`Try again: ${CLAUDE.path}`);
    expect(asked().at(-1)).toEqual({ do: "connect", agents: ["claude-code"] });
    await answer("connect", wrote([{ ...CLAUDE, reason: "It is still busy." }]));
    expect(lines()).toHaveLength(4);
    expect(lines()[0]?.textContent).toContain("It is still busy.");
    expect(focused()).toBe(`Try again: ${CLAUDE.path}`);
  });

  it("keeps its line beside the reason of a refusal", async () => {
    await begin([HOOKS]);
    await press(`Make it writable: ${HOOKS.path}`);
    await answer("writable", no("unsupported", "It belongs to somebody else."));
    expect(screen.getByText("It belongs to somebody else.")).toBeTruthy();
    expect(lines()).toHaveLength(1);
    expect(focused()).toBe(`Make it writable: ${HOOKS.path}`);
  });

  it("is gone when it was written, and with the last one the step is as at first", async () => {
    await begin([HOOKS]);
    expect(button("Open LEMON").className).toContain("ui-button-main");
    await press(`Make it writable: ${HOOKS.path}`);
    await answer("writable", wrote([], "yes"));
    expect(lines()).toHaveLength(0);
    expect(screen.queryByText(/could not write/)).toBeNull();
    expect(button("Connect and open").className).toContain("ui-button-main");
    expect(button("Later")).toBeTruthy();
    // LEMON is opened by the person alone.
    expect(asked().map((action) => action.do)).toEqual(["connect", "writable"]);
  });

  it("does not change the buttons of the step while all are tried again", async () => {
    await begin([HOOKS]);
    await press("Try again");
    expect(button("Connecting…").getAttribute("aria-busy")).toBe("true");
    expect(button("Open LEMON").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Later" })).toBeNull();
  });
});

describe("the focus", () => {
  const repair = async (name: string, what: "writable" | "connect", left: Failed) => {
    await press(name);
    await answer(what, wrote(left, "yes"));
  };

  it("goes to the next button of the list, and from its end to the first", async () => {
    const LAST: Failed[number] = { ...SKILL, repair: "again" };
    await begin([CLAUDE, TOML, HOOKS, LAST]);
    await repair(`Try again: ${CLAUDE.path}`, "connect", []);
    expect(focused()).toBe(`Open it: ${TOML.path}`);
    await repair(`Make it writable: ${HOOKS.path}`, "writable", [TOML]);
    expect(focused()).toBe(`Try again: ${LAST.path}`);
    await repair(`Try again: ${LAST.path}`, "connect", []);
    expect(focused()).toBe(`Open it: ${TOML.path}`);
  });

  it("passes over a file that was written with it", async () => {
    await begin([CLAUDE, HOOKS, TOML, { ...SKILL, repair: "again" }]);
    await repair(`Make it writable: ${HOOKS.path}`, "writable", []);
    expect(focused()).toBe(`Try again: ${SKILL.path}`);
  });

  it("goes to Connect when the list is empty", async () => {
    await begin([CLAUDE]);
    await repair(`Try again: ${CLAUDE.path}`, "connect", []);
    expect(focused()).toBe("Connect and open");
  });

  it("goes to the way on when nothing repairs what is left", async () => {
    await begin([HOOKS, SKILL]);
    await repair(`Make it writable: ${HOOKS.path}`, "writable", []);
    expect(focused()).toBe("Open LEMON");
  });

  it("stays with a person who went on meanwhile", async () => {
    await begin([CLAUDE]);
    await press(`Try again: ${CLAUDE.path}`);
    act(() => screen.getByRole("heading").focus());
    await answer("connect", wrote([], "yes"));
    expect(focused()).toBe("Which agents should LEMON connect?");
  });
});

describe("a file that is open", () => {
  it("stands in the place of the step, and Back goes to the button that opened it", async () => {
    await begin(ALL);
    await openIt();
    expect(asked().at(-1)).toEqual({ do: "agentFile", agent: "codex", path: TOML.path });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(lines()).toHaveLength(0);
    expect(focused()).toBe("Text of config.toml");
    // Save is the one main button, and it comes with the text.
    expect(document.querySelector(".ui-button-main")).toBeNull();
    await press("Back");
    expect(lines()).toHaveLength(4);
    expect(focused()).toBe(`Open it: ${TOML.path}`);
  });

  it("is not opened when it cannot be read, and the step says why", async () => {
    await begin([TOML]);
    await press(`Open it: ${TOML.path}`);
    await answer("agentFile", no("not_found", "It is gone."));
    expect(screen.getByText("It is gone.")).toBeTruthy();
    expect(lines()).toHaveLength(1);
  });

  it("is tried again after a save, in the step", async () => {
    await begin([TOML, HOOKS]);
    await openIt();
    await type();
    await press("Save");
    expect(asked().at(-1)).toMatchObject({
      do: "agentFileSave",
      text: "a = 1\nb = 2\n",
      was: "h2",
    });
    await answer("agentFileSave", ok({ hash: "h3" }));
    expect(asked().at(-1)).toEqual({ do: "connect", agents: ["codex"] });
    expect(lines()).toHaveLength(2);
    expect(focused()).toBe(`Open it: ${TOML.path}`);
    expect(button(`Open it: ${TOML.path}`).getAttribute("aria-busy")).toBe("true");
    await answer("connect", wrote([HOOKS]));
    expect(lines()).toHaveLength(1);
    expect(focused()).toBe(`Make it writable: ${HOOKS.path}`);
    // Nothing is read for a view that is gone.
    expect(asked().at(-1)?.do).toBe("connect");
  });

  it("keeps its line when it is still wrong after the save", async () => {
    await begin([TOML]);
    await openIt();
    await type();
    await press("Save");
    await answer("agentFileSave", ok({ hash: "h3" }));
    await answer("connect", wrote([{ ...TOML, line: 1 }]));
    expect(lines()[0]?.textContent).toContain("Line 1.");
    expect(focused()).toBe(`Open it: ${TOML.path}`);
  });

  it("stays with what was typed when it changed meanwhile", async () => {
    await begin([TOML]);
    await openIt();
    await type();
    await press("Save");
    await answer("agentFileSave", no("stale", "It changed."));
    expect(screen.getByText("It changed.")).toBeTruthy();
    expect(field().value).toBe("a = 1\nb = 2\n");
    expect(asked().filter((action) => action.do === "connect")).toHaveLength(1);
  });

  it("goes back also when Discard was asked for while it was saved", async () => {
    await begin([TOML]);
    await openIt();
    await type();
    await press("Save");
    await press("Discard");
    await answer("agentFileSave", ok({ hash: "h3" }));
    expect(useOpened.getState().file).toBeNull();
    expect(lines()).toHaveLength(1);
  });
});

describe("text that is not saved", () => {
  const STEP_BACK = "Back: How much do you want to see?";
  const isOver = () => kept.some(({ setup }) => setup === true);

  it("is asked about once at each way out", async () => {
    await begin([TOML]);
    await openIt();
    await type();
    for (const way of ["Back", STEP_BACK, "Open LEMON"]) {
      await press(way);
      expect(screen.getByRole("group").textContent, way).toContain("Discard the changes to");
      expect(focused(), way).toBe("Keep editing");
      await press("Keep editing");
      expect(field().value, way).toBe("a = 1\nb = 2\n");
    }
    expect(onBack).not.toHaveBeenCalled();
    expect(isOver()).toBe(false);
  });

  it("goes with Discard, and the person is where they wanted to go", async () => {
    await begin([TOML]);
    await openIt();
    await type();
    await press(STEP_BACK);
    await press("Discard");
    expect(onBack).toHaveBeenCalledOnce();
    expect(useOpened.getState().file).toBeNull();
    await openIt();
    await type();
    await press("Open LEMON");
    await press("Discard");
    expect(isOver()).toBe(true);
    // The settings do not have it open after the setup.
    expect(useOpened.getState().file).toBeNull();
  });

  it("is not asked about where nothing was typed", async () => {
    await begin([TOML]);
    await openIt();
    await press("Edit");
    await answer("agentFile", ok({ text: TEXT, hash: "h2" }));
    await press("Open LEMON");
    expect(screen.queryByRole("group")).toBeNull();
    expect(isOver()).toBe(true);
    expect(useOpened.getState().file).toBeNull();
  });
});
