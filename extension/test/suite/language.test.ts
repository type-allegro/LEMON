// Section 6.13: the extension's titles follow lemon.language even when VS Code is in English.
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { boundViewTitle } from "../../src/l10n";

export const suite = "real";

const titles = {
  "view.approvals": ["Approvals", "승인 요청"],
  "view.changes": ["Changes", "변경 사항"],
  "view.map": ["Project Map", "프로젝트 맵"],
  "view.decisions": ["Decisions", "결정"],
};

async function until(what: string, probe: () => boolean): Promise<void> {
  const end = Date.now() + 20_000;
  while (!probe()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export const tests: [string, () => Promise<void>][] = [
  [
    "sidebar and open Project Map tab titles follow lemon.language without a reload",
    async () => {
      assert.equal(vscode.env.language, "en");
      const ext = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
      assert.ok(ext);
      const lemon = ext.isActive ? ext.exports : await ext.activate();
      const config = vscode.workspace.getConfiguration("lemon");
      const original = config.inspect<string>("language")?.workspaceValue;
      const mapTab = () =>
        vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .find(
            (tab) =>
              tab.input instanceof vscode.TabInputWebview &&
              tab.input.viewType.endsWith("lemon.mapPanel"),
          );
      try {
        await config.update("language", "ko", vscode.ConfigurationTarget.Workspace);
        await vscode.commands.executeCommand("lemon.map.focus");
        await until("a tracked workspace", () =>
          lemon.service.stateList().some((s) => Boolean(s.id)),
        );
        await vscode.commands.executeCommand("lemon.openMap");
        await until("Korean Project Map tab", () => mapTab()?.label === "프로젝트 맵");
        await until("Korean sidebar titles", () =>
          Object.entries(titles).every(([key, [, ko]]) => boundViewTitle(lemon.l10n, key) === ko),
        );
        await config.update("language", "en", vscode.ConfigurationTarget.Workspace);
        await until("English Project Map tab", () => mapTab()?.label === "Project Map");
        await until("English sidebar titles", () =>
          Object.entries(titles).every(([key, [en]]) => boundViewTitle(lemon.l10n, key) === en),
        );
        assert.equal(ext.exports, lemon);
      } finally {
        await config.update("language", original, vscode.ConfigurationTarget.Workspace);
        const tab = mapTab();
        if (tab) await vscode.window.tabGroups.close(tab);
      }
    },
  ],
];
