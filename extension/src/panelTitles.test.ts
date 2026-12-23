import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { describe, expect, it, vi } from "vitest";
import { ChangesPanels } from "./changes/changesPanel";
import { ImpactPanels } from "./changes/impactPanel";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { MapPanels } from "./mapPanel";
import { RevertPanels } from "./revert";
import type { Language, Messages } from "./shared/l10n";
import { SessionWindow } from "./window";

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: { ...actual.window, createWebviewPanel: vi.fn(), activeTextEditor: undefined },
    workspace: { onDidChangeConfiguration: () => ({ dispose() {} }) },
    ViewColumn: { Active: -1 },
  };
});

function fakePanel(title: string): vscode.WebviewPanel {
  const disposed = new vscode.EventEmitter<void>();
  return {
    title,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => ({ dispose() {} }),
      postMessage: async () => true,
    },
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: disposed.event,
    dispose: () => disposed.fire(),
  } as unknown as vscode.WebviewPanel;
}

// Read each catalog once, as fileSources does in the extension.
const bundles = Object.fromEntries(
  (["en", "ko"] as const).map((language) => [
    language,
    Object.assign(
      {},
      ...["map", "changes", "common", "views"].map((area) =>
        JSON.parse(
          readFileSync(
            join(process.cwd(), "extension/l10n/src", `${area}.${language}.json`),
            "utf8",
          ),
        ),
      ),
    ),
  ]),
) as Record<Language, Messages>;

/** An in-memory Memento for the session window's first-run and follow settings. */
function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  } as vscode.Memento;
}

function fixture() {
  const setting = { value: "ko" };
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => setting.value,
    bundle: (language) => bundles[language],
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const state = {
    id: "w1",
    episodes: new Map(),
    folder: { name: "shop", path: "/shop", uri: vscode.Uri.file("/shop") },
  };
  const lemon = {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento(),
      workspaceState: memento(),
    },
    log: { line: () => undefined },
    l10n,
    service: {
      status: "unreachable",
      client: null,
      stateList: () => [state, { ...state, id: "w2" }],
      stateByWorkspace: () => state,
      onDidChange: () => ({ dispose() {} }),
    },
  } as unknown as Lemon;
  return { lemon, setting };
}

describe("LEMON editor tab titles", () => {
  it.each([
    {
      name: "map",
      en: "Project Map · shop",
      ko: "프로젝트 맵 · shop",
      setup: (lemon: Lemon) => {
        const owner = new MapPanels(lemon);
        return {
          owner,
          open: () => owner.open({ workspace: "w1" }),
          adopt: (panel: vscode.WebviewPanel) => owner.adopt(panel, "w1"),
        };
      },
    },
    {
      name: "changes",
      en: "Changes · Episode #1",
      ko: "변경 사항 · 에피소드 #1",
      setup: (lemon: Lemon) => {
        const owner = new ChangesPanels(lemon);
        const initial = { host: "local", workspace: "w1", scope: { episode: 1 } };
        return {
          owner,
          open: () => owner.open(initial),
          adopt: (panel: vscode.WebviewPanel) => owner.adopt(panel, initial),
        };
      },
    },
    {
      name: "impact",
      en: "Impact",
      ko: "영향 범위",
      setup: (lemon: Lemon) => {
        const owner = new ImpactPanels(lemon);
        const initial = { host: "local", workspace: "w1", paths: ["a.ts"] };
        return {
          owner,
          open: () => owner.open(initial),
          adopt: (panel: vscode.WebviewPanel) => owner.adopt(panel, initial),
        };
      },
    },
    {
      name: "revert",
      en: "Revert",
      ko: "되돌리기",
      setup: (lemon: Lemon) => {
        const owner = new RevertPanels(lemon);
        const target = { kind: "episode" as const, episode: 1 };
        return {
          owner,
          open: () => owner.open({ workspace: "w1", target }),
          adopt: (panel: vscode.WebviewPanel) => owner.adopt(panel, "local", "w1", target),
        };
      },
    },
    {
      name: "session window",
      en: "LEMON",
      ko: "LEMON",
      setup: (lemon: Lemon) => {
        const owner = new SessionWindow(lemon);
        return {
          owner,
          open: () => owner.open(),
          adopt: (panel: vscode.WebviewPanel) => owner.adopt(panel),
        };
      },
    },
  ])("sets $name at open and restore and updates it live", async ({ en, ko, setup }) => {
    const { lemon, setting } = fixture();
    const { owner, open, adopt } = setup(lemon);
    const created = fakePanel("");
    vi.mocked(vscode.window.createWebviewPanel).mockImplementation((_type, title) => {
      created.title = title;
      return created;
    });
    try {
      await open();
      expect(created.title).toBe(ko);
      setting.value = "en";
      lemon.l10n.refresh();
      expect(created.title).toBe(en);
      created.dispose();
      const restored = fakePanel(en);
      setting.value = "ko";
      lemon.l10n.refresh();
      adopt(restored);
      expect(restored.title).toBe(ko);
      setting.value = "en";
      lemon.l10n.refresh();
      expect(restored.title).toBe(en);
      restored.dispose();
      setting.value = "ko";
      lemon.l10n.refresh();
      expect(restored.title).toBe(en);
    } finally {
      owner.dispose();
    }
  });
});
