// The Run that `lemon.openRun`, `lemon.approveRun` and `lemon.rejectRun` ask for when nothing names
// one (docs/extension.md section 14.7): of a folder of this window or of desktop, and a Run of
// desktop is named and opened as one of desktop.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "./extension";
import { activeRunPanels, registerRuns } from "./runs";

interface Item {
  label: string;
  description?: string;
}
const ui = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  lists: [] as { items: Item[]; placeHolder: string }[],
  /** The item of each list in turn that the person takes. */
  takes: [] as string[],
  told: [] as string[],
  /** The Run tabs that were opened: the Run and its host. */
  opened: [] as unknown[][],
  link: "connected",
  paired: true,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
    window: {
      ...actual.window,
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      showQuickPick: async (items: Item[], options: { placeHolder: string }) => {
        ui.lists.push({ items, placeHolder: options.placeHolder });
        const take = ui.takes.shift();
        return items.find((item) => item.label === take);
      },
      showInformationMessage: async (text: string) => void ui.told.push(text),
      showWarningMessage: async (text: string) => void ui.told.push(text),
      showErrorMessage: async (text: string) => void ui.told.push(text),
    },
    workspace: {
      getConfiguration: () => ({ get: () => undefined }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
  };
});

const calls: string[] = [];
const run = (id: string, number: number, title: string) => ({
  id,
  number,
  title,
  state: "verified",
  agents: [{ letter: "a", tool: "codex" }],
});
const host = (name: string, runs: unknown[]) => async (method: string, params: object) => {
  calls.push(`${name} ${method} ${JSON.stringify(params)}`);
  if (method === "coderun.list") return { runs };
  throw new Error("not in this test");
};

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  return {
    ...actual,
    activeRemote: () =>
      ui.paired
        ? {
            link: { state: ui.link },
            client: () => ({ call: host("desktop", [run("cr-far", 3, "Sort the notes")]) }),
            workspaces: () => [
              { host: "desktop", workspace: { id: "dw1", root: "/home/ada/notes", name: "notes" } },
            ],
          }
        : null,
    onDidChangeRemote: () => ({ dispose() {} }),
  };
});

function openRun(folders = ["expense-cli"]): Promise<unknown> {
  const lemon = {
    context: { extensionUri: vscode.Uri.file("/ext") },
    log: { line: () => undefined },
    l10n: {
      t: (key: string, args: Record<string, unknown> = {}) =>
        [key, ...Object.values(args)].join("|"),
      onDidChange: () => ({ dispose() {} }),
    },
    service: {
      client: { call: host("local", [run("cr-near", 1, "Round the total")]) },
      stateList: () =>
        folders.map((name) => ({ id: `w-${name}`, folder: { name, path: `C:/work/${name}` } })),
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
    },
  } as unknown as Lemon;
  ui.handlers.clear();
  registerRuns(lemon);
  vi.spyOn(activeRunPanels()!, "open").mockImplementation(async (...args) => {
    ui.opened.push(args);
  });
  return Promise.resolve(ui.handlers.get("lemon.openRun")!());
}
const labels = (at: number) => ui.lists[at]?.items.map((item) => item.label);

beforeEach(() => {
  ui.lists = [];
  ui.takes = [];
  ui.told = [];
  ui.opened = [];
  ui.link = "connected";
  ui.paired = true;
  calls.length = 0;
});

describe("lemon.openRun with nothing named", () => {
  it("offers desktop's folder beside this window's, and its Runs as those of desktop", async () => {
    ui.takes = ["remote.tabTitle|notes", "remote.tabTitle|runs.pick.label|3|Sort the notes"];
    await openRun();
    expect(ui.lists[0]).toMatchObject({
      placeHolder: "runs.pickWorkspace",
      items: [
        { label: "expense-cli", description: "C:/work/expense-cli" },
        { label: "remote.tabTitle|notes", description: "/home/ada/notes" },
      ],
    });
    expect(labels(1)).toEqual(["remote.tabTitle|runs.pick.label|3|Sort the notes"]);
    expect(calls[0]).toBe('desktop coderun.list {"workspace":"dw1","limit":50}');
    expect(calls.filter((call) => call.startsWith("local"))).toEqual([]);
    expect(ui.opened).toEqual([["cr-far", "desktop"]]);
  });

  it("lists this window's Runs as before when its folder is chosen", async () => {
    ui.takes = ["expense-cli", "runs.pick.label|1|Round the total"];
    await openRun();
    expect(labels(1)).toEqual(["runs.pick.label|1|Round the total"]);
    expect(calls).toEqual(['local coderun.list {"workspace":"w-expense-cli","limit":50}']);
    expect(ui.opened).toEqual([["cr-near", "local"]]);
  });

  it("asks for no folder without a paired desktop, and offers desktop's when none is open here", async () => {
    ui.paired = false;
    await openRun();
    expect(labels(0)).toEqual(["runs.pick.label|1|Round the total"]);
    expect(ui.lists[0]!.placeHolder).toBe("runs.pick.placeholder");

    ui.paired = true;
    await openRun([]);
    expect(labels(1)).toEqual(["remote.tabTitle|runs.pick.label|3|Sort the notes"]);
    expect(ui.told).toEqual([]);
  });

  it("says that desktop's Runs are not in the list while desktop is away, and asks it nothing", async () => {
    ui.link = "lost";
    await openRun();
    expect(labels(0)).toEqual(["runs.pick.label|1|Round the total"]);
    expect(ui.lists[0]!.placeHolder).toBe("runs.pick.placeholder runs.pick.away");
    await openRun([]);
    expect(ui.told).toEqual(["runs.noWorkspace runs.pick.away"]);
    expect(calls.filter((call) => call.startsWith("desktop"))).toEqual([]);
  });
});
