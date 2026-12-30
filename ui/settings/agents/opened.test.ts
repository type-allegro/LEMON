// A settings file of an agent that is open in the settings (docs/inside.md section 10): it is saved
// with the hash that was read, its agent is connected again, and no press but `Discard` loses what was
// typed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Action, Reply } from "../../../shared/bridge.ts";
import { useShell } from "../../state/shell.ts";
import { settle } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { usePage } from "../page.ts";
import { useConnecting } from "./connecting.ts";
import {
  discard,
  edit,
  goBack,
  isUnsaved,
  keepEditing,
  openFile,
  reload,
  save,
  stopEditing,
  type,
  useOpened,
} from "./opened.ts";

const PATH = "~/.codex/config.toml";
let open: { action: Action; answer: (reply: Reply) => Promise<void> }[];
/** How many files with unsaved text the window was told of, each time (docs/desktop.md 10.3). */
let told: number[];
const ok = (result: unknown): Reply => ({ ok: true, result });
const no = (kind: string, message = "Refused."): Reply => ({
  ok: false,
  error: { kind, message, code: null },
});
const done = () => open.map(({ action }) => action.do);
/** Answers the last thing that was asked, which has to be this. */
async function answer(what: Action["do"], reply: Reply): Promise<Action> {
  const last = open.at(-1);
  if (last?.action.do !== what) throw new Error(`${what} was not asked last: ${done().join()}`);
  await last.answer(reply);
  return last.action;
}
const file = () => useOpened.getState().file;
const none = ok({ agents: [], failed: [] });

beforeEach(() => {
  open = [];
  vi.stubGlobal("window", {
    lemonade: {
      act: (action: Action) => {
        // The window only hears this, and nothing waits for its answer.
        if (action.do === "unsaved") {
          told.push(action.files);
          return Promise.resolve(ok(null));
        }
        return new Promise<Reply>((resolve) =>
          open.push({
            action,
            answer: (reply) => {
              resolve(reply);
              return settle();
            },
          }),
        );
      },
    },
  });
  useOpened.setState({ file: null, left: null });
  told = [];
  useConnecting.setState(useConnecting.getInitialState(), true);
  useShell.setState({ agents: [] });
  usePage.setState({ page: "agents" });
  useView.setState({ over: "settings" });
});

async function begin(text = "a = 1\r\nb =\r\n", hash = "h1"): Promise<void> {
  void openFile("codex", PATH);
  await answer("agentFile", ok({ text, hash }));
}
async function typed(text = "a = 1\nb = 2\n"): Promise<void> {
  await begin();
  void edit();
  await answer("agentFile", ok({ text: "a = 1\r\nb =\r\n", hash: "h2" }));
  type(text);
}

describe("opening", () => {
  it("shows the text, and holds the other buttons until it came", async () => {
    void openFile("codex", PATH);
    void openFile("codex", "~/.codex/hooks.json");
    expect(open.map(({ action }) => action)).toEqual([
      { do: "agentFile", agent: "codex", path: PATH },
    ]);
    expect(useConnecting.getState().doing).toMatchObject({ what: "open", path: PATH });
    await answer("agentFile", ok({ text: "a\r\n", hash: "h1" }));
    expect(useConnecting.getState().doing).toBeNull();
    expect(file()).toMatchObject({ path: PATH, first: "a\n", text: null, was: "h1" });
  });

  it("says at the agent why a file cannot be opened", async () => {
    void openFile("codex", PATH);
    await answer("agentFile", no("not_found", "Gone."));
    expect(file()).toBeNull();
    expect(useConnecting.getState()).toMatchObject({
      doing: null,
      refused: { agents: ["codex"], message: "Gone." },
    });
  });
});

describe("editing", () => {
  it("tells the window while what was typed is not saved, so that closing it asks", async () => {
    await begin();
    expect(told).toEqual([]);
    void edit();
    await answer("agentFile", ok({ text: "a = 1\r\nb =\r\n", hash: "h2" }));
    // A field that has what the file has is nothing to lose.
    expect(told).toEqual([]);
    type("a = 1\nb = 2\n");
    type("a = 1\nb = 23\n");
    expect(told).toEqual([1]);
    type("a = 1\nb =\n");
    expect(told).toEqual([1, 0]);
  });

  it("begins with the file as it is then", async () => {
    await begin();
    void edit();
    void edit();
    expect(done()).toEqual(["agentFile", "agentFile"]);
    await answer("agentFile", ok({ text: "new", hash: "h2" }));
    expect(file()).toMatchObject({ first: "new", text: "new", was: "h2" });
    expect(isUnsaved(file())).toBe(false);
    // Nothing was typed, so there is nothing to save and nothing to ask.
    void save();
    expect(done()).toHaveLength(2);
    stopEditing();
    expect(file()).toMatchObject({ text: null, question: null });
  });

  it("stays with the text when the file cannot be read", async () => {
    await begin();
    void edit();
    await answer("agentFile", no("not_found", "Gone."));
    expect(file()).toMatchObject({ text: null, doing: null, problem: { message: "Gone." } });
  });
});

describe("saving", () => {
  it("writes with the line ends of the file, connects the agent, and reads the file again", async () => {
    await typed();
    void save();
    void save();
    expect(await answer("agentFileSave", ok({ hash: "h3" }))).toEqual({
      ...{ do: "agentFileSave", agent: "codex", path: PATH },
      ...{ text: "a = 1\r\nb = 2\r\n", was: "h2" },
    });
    expect(file()).toMatchObject({ text: null, first: "a = 1\nb = 2\n", doing: "connect" });
    expect(await answer("connect", none)).toEqual({ do: "connect", agents: ["codex"] });
    expect(file()).toMatchObject({ isTried: true });
    await answer("agentFile", ok({ text: "a = 1\nb = 2\n# LEMON\n", hash: "h4" }));
    expect(file()).toMatchObject({ first: "a = 1\nb = 2\n# LEMON\n", was: "h4", doing: null });
    expect(done().filter((what) => what === "agentFileSave")).toHaveLength(1);
  });

  it("keeps what was typed when the file changed meanwhile, and Reload shows the other text", async () => {
    await typed();
    void save();
    await answer("agentFileSave", no("stale", "It changed."));
    expect(file()).toMatchObject({ text: "a = 1\nb = 2\n", problem: { kind: "stale" } });
    expect(done()).not.toContain("connect");
    reload();
    expect(file()?.question).not.toBeNull();
    expect(done().at(-1)).toBe("agentFileSave");
    discard();
    await answer("agentFile", ok({ text: "theirs", hash: "h9" }));
    expect(file()).toMatchObject({ text: "theirs", first: "theirs", was: "h9", turn: 1 });
    expect(file()).toMatchObject({ problem: null, question: null });
  });

  it("loses nothing when the reading after Reload fails", async () => {
    await typed();
    reload();
    discard();
    await answer("agentFile", no("internal"));
    expect(file()).toMatchObject({ text: "a = 1\nb = 2\n", turn: 0 });
  });

  it("goes on with what the person wanted once it is saved", async () => {
    await typed();
    void save();
    goBack();
    expect(file()?.question).not.toBeNull();
    await answer("agentFileSave", ok({ hash: "h3" }));
    expect(file()).toBeNull();
    expect(useOpened.getState().left).toEqual({ agent: "codex", path: PATH });
    // The agent is connected all the same, and nothing is read for a view that is gone.
    await answer("connect", none);
    expect(done().at(-1)).toBe("connect");
  });

  it("takes the question away when it is refused", async () => {
    await typed();
    void save();
    goBack();
    await answer("agentFileSave", no("internal"));
    expect(file()).toMatchObject({ question: null, text: "a = 1\nb = 2\n" });
  });
});

describe("leaving", () => {
  it("asks once, and keeps the text until the answer", async () => {
    await typed();
    goBack();
    expect(file()).toMatchObject({ text: "a = 1\nb = 2\n" });
    keepEditing();
    expect(file()).toMatchObject({ question: null, text: "a = 1\nb = 2\n" });
    goBack();
    discard();
    expect(file()).toBeNull();
  });

  it("asks before another page and before the settings close", async () => {
    await typed();
    usePage.setState({ page: "rules" });
    expect(usePage.getState().page).toBe("agents");
    expect(file()?.question).not.toBeNull();
    keepEditing();
    useView.getState().setOver(null);
    expect(useView.getState().over).toBe("settings");
    discard();
    expect(useView.getState().over).toBeNull();
    expect(file()).toBeNull();
  });

  it("asks nothing when nothing was typed, and the file is closed", async () => {
    await begin();
    usePage.setState({ page: "rules" });
    expect(usePage.getState().page).toBe("rules");
    expect(file()).toBeNull();
    usePage.setState({ page: "agents" });
    await begin();
    useView.getState().setOver(null);
    expect(file()).toBeNull();
    expect(useOpened.getState().left).toBeNull();
  });
});
