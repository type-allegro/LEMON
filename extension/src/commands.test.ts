// Commands, keybindings, settings and views of the manifest (docs/extension.md sections 6.7, 6.10,
// 6.12 and 6.13).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");
const key = (value: unknown) => String(value).replace(/^%|%$/g, "");

/** The commands of section 6.12. */
const SECTION_6_12 = [
  "openSessionWindow",
  "openSessionWindowInNewWindow",
  "openMap",
  "openChanges",
  "openRun",
  "newTask",
  "newRun",
  "pauseSession",
  "continueSession",
  "interruptSession",
  "stopSession",
  "resumeSession",
  "approve",
  "deny",
  "previousSession",
  "nextSession",
  "nextArea",
  "retryLink",
  "approveRun",
  "rejectRun",
  "toggleFollow",
  "followDiff",
  "showImpact",
  "runRelatedTests",
  "revertEdit",
  "revertFile",
  "revertEpisode",
  "revertSession",
  "revertRun",
  "importSession",
  "editRule",
  "removeRule",
  "connectAgent",
  "connectClaudeCode",
  "disconnectClaudeCode",
  "connectCodex",
  "disconnectCodex",
  "connectCursor",
  "disconnectCursor",
  "pairDesktop",
  "acceptLaptop",
  "unpairDesktop",
  "removeLaptop",
  "installCli",
  "showLatency",
  "openEpisode",
  "whyChanged",
  "showDiff",
  "confirmDecision",
  "replaceDecision",
  "retireDecision",
  "recordDecision",
  "refresh",
  "toggleRecording",
  "showLog",
].map((c) => "lemon." + c);

const commands = manifest.contributes.commands as {
  command: string;
  title: string;
  category: string;
}[];
const palette = manifest.contributes.menus.commandPalette as { command: string; when: string }[];
const keys = manifest.contributes.keybindings as {
  command: string;
  key: string;
  args?: unknown;
  when?: string;
}[];

describe("manifest", () => {
  it("contributes every command of section 6.12 under LEMON, titled in English and Korean", () => {
    const ids = commands.map((c) => c.command);
    expect(ids).toEqual(expect.arrayContaining(SECTION_6_12));
    for (const c of commands) {
      expect(c.category, c.command).toBe("LEMON");
      expect(en[key(c.title)], c.command).toBeTruthy();
      expect(ko[key(c.title)], c.command).toBeTruthy();
    }
    expect(ko[key(commands.find((c) => c.command === "lemon.interruptSession")?.title)]).toBe(
      "이번 턴 중지",
    );
  });

  it("hides the commands that need an argument from the palette", () => {
    const hidden = palette.filter((p) => p.when === "false").map((p) => p.command);
    for (const id of [
      "openEpisode",
      "showDiff",
      "revertEdit",
      "editRule",
      "removeRule",
      "approveRun",
    ]) {
      expect(hidden).toContain("lemon." + id);
    }
    expect(palette.find((p) => p.command === "lemon.openSessionWindowInNewWindow")?.when).toBe(
      "lemon.canMoveToNewWindow",
    );
  });

  it("binds the keys of section 6.10 on the active LEMON webview only", () => {
    const window = "activeWebviewPanelId == 'lemon.session'";
    const bound = (k: string) => keys.filter((b) => b.key === k);
    for (const k of [
      "alt+a",
      "alt+d",
      "ctrl+enter",
      "alt+p",
      "alt+x",
      "alt+n",
      "alt+up",
      "alt+down",
      "alt+m",
      "f6",
      "alt+r",
    ]) {
      expect(bound(k).length, k).toBeGreaterThan(0);
      for (const b of bound(k))
        expect(b.when ?? "", k).toMatch(/^activeWebviewPanelId == 'lemon\.(session|revert|run)'/);
    }
    expect(bound("alt+a")[0]).toMatchObject({
      command: "lemon.approve",
      when: window + " && !inQuickOpen",
    });
    expect(
      bound("alt+p")
        .map((b) => b.command)
        .sort(),
    ).toEqual(["lemon.continueSession", "lemon.pauseSession", "lemon.pauseSession"]);
    // The Run tab has the two keys its buttons name (section 14.7); its page pauses and continues.
    const run = keys.filter((b) => b.when?.includes("'lemon.run'"));
    expect(run.map((b) => [b.key, b.command, b.args])).toEqual([
      ["alt+a", "lemon.approve", { key: true }],
      ["alt+p", "lemon.pauseSession", { key: true }],
    ]);
  });

  it("opens LEMON with its key from a focused terminal too", () => {
    expect(manifest.contributes.configurationDefaults).toEqual({
      "terminal.integrated.commandsToSkipShell": ["lemon.openSessionWindow"],
    });
  });

  it("leaves its keys to Quick Open while that is on top of a LEMON page", () => {
    // Ctrl+Enter in Go to File opens the file to the side, and Alt+A there answers no request.
    const inPages = keys.filter((b) => b.when?.includes("activeWebviewPanelId"));
    expect(inPages.length).toBeGreaterThanOrEqual(13);
    expect(inPages.filter((b) => !b.when?.split(" && ").includes("!inQuickOpen"))).toEqual([]);
  });

  it("contributes the settings of section 6.12, lemon.language with auto, en and ko", () => {
    const properties = manifest.contributes.configuration.properties;
    for (const name of [
      "lemon.root",
      "lemon.hostPath",
      "lemon.recordEdits",
      "lemon.editor.codeLens",
      "lemon.editor.decorations",
      "lemon.follow.enabled",
      "lemon.newTask.tools",
      "lemon.risk.alwaysAsk",
      "lemon.map.exclude",
      "lemon.run.verifyCommand",
      "lemon.prices",
      "lemon.language",
    ]) {
      expect(properties[name], name).toBeDefined();
      expect(ko[key(properties[name].description)], name).toBeTruthy();
    }
    expect(properties["lemon.language"]).toMatchObject({
      enum: ["auto", "en", "ko"],
      default: "auto",
    });
    expect(properties["lemon.newTask.tools"].default).toEqual({
      edit: "allow",
      bash: "ask",
      web: "ask",
    });
  });

  it("puts five views in the LEMON container in the order of section 6.7, and names l10n and the listing", () => {
    expect(manifest.contributes.views.lemon.map((v: { id: string }) => v.id)).toEqual([
      "lemon.map",
      "lemon.sessions",
      "lemon.approvals",
      "lemon.changesView",
      "lemon.decisions",
    ]);
    expect(manifest.contributes.viewsContainers.panel).toBeUndefined();
    expect(manifest).toMatchObject({
      l10n: "./l10n",
      icon: "media/icon.png",
      galleryBanner: { color: "#1F1F1F", theme: "dark" },
      categories: ["AI", "Visualization", "Other"],
      keywords: ["agents", "claude code", "codex", "cursor", "code review"],
      license: "MIT",
      publisher: "type-allegro",
    });
  });
});
