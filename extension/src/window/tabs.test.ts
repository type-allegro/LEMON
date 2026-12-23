// One LEMON tab after a reload (docs/extension.md section 6.1, G8-INSTEV-1 item 1): VS Code
// restores a background tab only when it is shown, so the window and the Project Map show the tab
// that is there and open no second one.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { MapPanels } from "../mapPanel";
import { SessionWindow } from "./index";

type Tab = { label: string; input: unknown; group: { viewColumn: number; tabs: Tab[] } };
type Serializer = (panel: unknown, state: unknown) => Promise<void>;

const ui = vi.hoisted(() => ({
  created: [] as string[],
  /** Whether each window made left the focus where it was. */
  kept: [] as unknown[],
  commands: [] as unknown[][],
  groups: [] as { viewColumn: number; tabs: unknown[] }[],
  focused: 0,
  /** Restores the panel of a tab once it is shown, as VS Code does. */
  restore: (_tab: unknown) => undefined as void,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: (type: string, _title: string, column: { preserveFocus?: boolean }) => {
        ui.created.push(type);
        ui.kept.push(column.preserveFocus);
        return panel();
      },
      get tabGroups() {
        return { all: ui.groups };
      },
      activeTextEditor: undefined,
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
    commands: {
      executeCommand: async (command: string, ...args: unknown[]) => {
        ui.commands.push([command, ...args]);
        const names = ["First", "Second", "Third"];
        const group = names.findIndex((name) => command.includes(`focus${name}EditorGroup`));
        if (group >= 0) ui.focused = group;
        if (command === "workbench.action.openEditorAtIndex") {
          const tab = ui.groups[ui.focused]!.tabs[args[0] as number];
          setTimeout(() => ui.restore(tab), 5);
        }
      },
      registerCommand: () => ({ dispose() {} }),
    },
    ViewColumn: { Active: -1, One: 1 },
  };
});

function panel() {
  const disposed: (() => void)[] = [];
  return {
    title: "",
    visible: true,
    reveal: vi.fn(),
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: () => ({ dispose() {} }),
      postMessage: async () => true,
    },
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: (listener: () => void) => {
      disposed.push(listener);
      return { dispose() {} };
    },
    dispose: () => disposed.forEach((listener) => listener()),
  };
}

/** Groups with these tabs, each `[label, view type]` or the name of a file. */
function layout(...groups: ([string, string] | string)[][]): void {
  ui.groups = groups.map((tabs, index) => {
    const group = { viewColumn: index + 1, tabs: [] as Tab[] };
    group.tabs = tabs.map((tab) =>
      typeof tab === "string"
        ? { label: tab, input: { uri: tab }, group }
        : { label: tab[0], input: { viewType: `mainThreadWebview-${tab[1]}` }, group },
    );
    return group;
  });
}

function lemon(folders = ["shop"]): Lemon {
  const states = folders.map((name) => ({
    id: `w-${name}`,
    workspace: { id: `w-${name}`, root: `/tmp/${name}`, name, seq: 1 },
    folder: { path: `/tmp/${name}`, name },
    sessions: new Map(),
    events: [],
    after: 0,
    episodeList: () => [],
    decisionList: () => [],
  }));
  const memento = {
    keys: () => [],
    get: (_: string, fallback?: unknown) => fallback,
    update: async () => undefined,
  };
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento,
      workspaceState: memento,
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => ({
        "map.panelTitle": "Project Map",
        "map.panelTitleWorkspace": "Project Map · {name}",
      }),
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      client: null,
      stateList: () => states,
      stateByWorkspace: (id: string) => states.find((state) => state.id === id),
      onDidChange: () => ({ dispose() {} }),
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const openedAt = () =>
  ui.commands.filter(([command]) => /EditorGroup$|openEditorAtIndex/.test(String(command)));

beforeEach(() => {
  ui.created = [];
  ui.kept = [];
  ui.commands = [];
  ui.groups = [];
  ui.focused = 0;
  ui.restore = () => undefined;
});

describe("the session window", () => {
  function restoring(win: SessionWindow, state: unknown = undefined) {
    ui.restore = (tab) => {
      if ((tab as Tab).label === "LEMON")
        void (win.serializer.deserializeWebviewPanel as Serializer)(panel(), state);
    };
  }

  it("shows the background tab of before the reload and opens no second one", async () => {
    layout(["a.ts"], ["b.ts", ["LEMON", "lemon.session"], "c.ts"]);
    const win = new SessionWindow(lemon());
    restoring(win);
    win.open();
    win.open();
    await settle();
    expect(ui.created).toEqual([]);
    const shown = [
      ["workbench.action.focusSecondEditorGroup"],
      ["workbench.action.openEditorAtIndex", 1],
    ];
    expect(openedAt()).toEqual([...shown, ...shown]);
    expect(win.isOpen).toBe(true);
    win.dispose();
  });

  it("opens on the session asked for, not on the one the restored page showed", async () => {
    layout([["LEMON", "lemon.session"]]);
    const win = new SessionWindow(lemon());
    restoring(win, { selected: { host: "local", session: 3 } });
    win.open({ selection: { host: "local", session: 9 } });
    await settle();
    expect(JSON.parse(win.diagnostics()).selection).toEqual({ host: "local", session: 9 });

    const plain = new SessionWindow(lemon());
    restoring(plain, { selected: { host: "local", session: 3 } });
    plain.open();
    await settle();
    expect(JSON.parse(plain.diagnostics()).selection).toEqual({ host: "local", session: 3 });
    win.dispose();
    plain.dispose();
  });

  // The person has just installed LEMON and types in the command list or in a file.
  it("leaves the focus where it is when it opens by itself on the first run", async () => {
    layout(["a.ts"]);
    const first = new SessionWindow(lemon());
    await first.revealFirstRun();
    expect(first.openedForFirstRun).toBe(true);
    expect([ui.created, ui.kept]).toEqual([["lemon.session"], [true]]);
    first.dispose();
    const asked = new SessionWindow(lemon());
    asked.open();
    expect(ui.kept).toEqual([true, false]);
    asked.dispose();
  });

  it("gives the focus back to the side bar when it opened with it", async () => {
    layout([["LEMON", "lemon.session"]]);
    const win = new SessionWindow(lemon());
    restoring(win);
    win.containerVisible();
    await settle();
    expect(ui.created).toEqual([]);
    expect(ui.commands.at(-1)).toEqual(["workbench.action.focusSideBar"]);
    win.dispose();
  });

  // VS Code takes the tab of a closed page out of its list a moment after the page is gone.
  it("closed and opened again at once is a new window, not a wait for the tab that is leaving", () => {
    const win = new SessionWindow(lemon());
    win.open();
    layout(["a.ts", ["LEMON", "lemon.session"]]);
    win.close();
    expect(win.isOpen).toBe(false);
    win.open();
    expect(ui.created).toEqual(["lemon.session", "lemon.session"]);
    expect(openedAt()).toEqual([]);
    win.dispose();
  });

  it("opens a new window when there is no tab, or only other tabs", () => {
    layout(["a.ts", ["Run", "lemon.run"], ["Other", "other.session"]]);
    const win = new SessionWindow(lemon());
    win.open();
    expect(ui.created).toEqual(["lemon.session"]);
    win.dispose();
  });
});

describe("the Project Map tab", () => {
  it("shows the background tab of before the reload, also with the title of another language", async () => {
    for (const label of ["Project Map", "프로젝트 지도"]) {
      layout(["a.ts", [label, "lemon.mapPanel"]]);
      ui.created = [];
      const maps = new MapPanels(lemon());
      ui.restore = () => maps.adopt(panel() as never, "w-shop");
      expect(maps.open()).toBe(true);
      await settle();
      expect(ui.created, label).toEqual([]);
      maps.dispose();
    }
  });

  it("opens a new map as soon as the tab it waited for has left the list", async () => {
    layout(["a.ts", ["Project Map", "lemon.mapPanel"]]);
    const maps = new MapPanels(lemon());
    ui.restore = () => layout(["a.ts"]);
    maps.open();
    await settle();
    expect(ui.created).toEqual(["lemon.mapPanel"]);
    maps.dispose();
  });

  it("opens another folder's map beside the one that is there", async () => {
    layout([["Project Map · shop", "lemon.mapPanel"]]);
    const maps = new MapPanels(lemon(["shop", "docs"]));
    ui.restore = () => maps.adopt(panel() as never, "w-shop");
    maps.open({ workspace: "w-docs" });
    expect(ui.created).toEqual(["lemon.mapPanel"]);
    maps.open({ workspace: "w-shop" });
    await settle();
    expect(ui.created).toEqual(["lemon.mapPanel"]);
    maps.dispose();
  });
});
