// Alt+A and Alt+P in a Run tab (docs/extension.md section 14.7): the tab in front gets the key, as
// its page listens for it, and only that tab.
import * as vscode from "vscode";
import { describe, expect, it, vi } from "vitest";
import { Approvals } from "./approvals";
import type { Lemon } from "./extension";
import { RunPanels, registerRuns } from "./runs";

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: { ...actual.window, registerWebviewPanelSerializer: () => ({ dispose() {} }) },
    commands: { ...actual.commands, registerCommand: () => ({ dispose() {} }) },
  };
});

const never = () => ({ dispose() {} });

function lemon(): Lemon {
  return {
    context: { extensionUri: vscode.Uri.file("/ext"), extension: { packageJSON: {} } },
    log: { line: () => undefined },
    l10n: { language: "en", t: (key: string) => key, catalog: () => ({}), onDidChange: never },
    service: { status: "connected", client: null, onDidChange: never, stateList: () => [] },
  } as unknown as Lemon;
}

/** The tab of a Run whose page is loaded, and the keys it got. */
async function tab(panels: RunPanels, run: string, active: boolean) {
  const keys: unknown[] = [];
  let hear = async (_: unknown) => {};
  const panel = {
    active,
    visible: active,
    title: "",
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: (listener: typeof hear) => {
        hear = listener;
        return never();
      },
      postMessage: async (message: { type: string }) => {
        if (message.type === "key") keys.push(message);
      },
    },
    onDidChangeViewState: never,
    onDidDispose: never,
    dispose() {},
  };
  panels.adopt(panel as unknown as vscode.WebviewPanel, "local", run);
  await hear({ type: "ready" });
  await vi.waitFor(async () => {
    await panels.receive(run, { type: "ready" });
  });
  return { panel, keys };
}

describe("the keys of the Run tab", () => {
  it("go to the tab in front, and to none when another editor is", async () => {
    const panels = new RunPanels(lemon());
    const behind = await tab(panels, "cr-1", false);
    const front = await tab(panels, "cr-2", true);
    expect(await panels.key("approve")).toBe(true);
    expect(await panels.key("pause")).toBe(true);
    expect(front.keys).toEqual([
      { type: "key", command: "approve" },
      { type: "key", command: "pause" },
    ]);
    front.panel.active = false;
    expect(await panels.key("approve")).toBe(false);
    expect(behind.keys).toEqual([]);
    expect(front.keys).toHaveLength(2);
    panels.dispose();
  });

  it("take Alt+A from lemon.approve before the quick pick, not Alt+D", async () => {
    const registered = registerRuns(lemon());
    const panels = registered.find((each) => each instanceof RunPanels) as RunPanels;
    const front = await tab(panels, "cr-3", true);
    const approvals = new Approvals(lemon());
    const asked = vi.spyOn(approvals, "target").mockResolvedValue(undefined);
    await approvals.approveCommand({ key: true });
    expect(front.keys).toEqual([{ type: "key", command: "approve" }]);
    expect(asked).not.toHaveBeenCalled();
    await approvals.denyCommand({ key: true });
    expect(asked).toHaveBeenCalledTimes(1);
    for (const each of registered) each.dispose();
    await approvals.approveCommand({ key: true });
    expect(front.keys).toHaveLength(1);
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
