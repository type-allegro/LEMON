// What the commands of Connect say until an agent has loaded LEMON's hooks (docs/extension.md
// sections 4.6 and 19.4, DF9 and CN18): the line of Codex in the quick pick and its banner, the reload notice of
// Cursor. The commands are the real ones, on real files in a temporary home; the host and VS Code
// are played.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { Actions } from "../actions";
import { type Banner, codexTrustBanner, doneCommand, registerCodexTrust } from "../codexTrust";
import type { Lemon } from "../extension";
import type { HooksHeard, Session } from "../shared/journal";
import { type Language, translate } from "../shared/l10n";
import { cursorReloadBanner } from "./cursorReload";
import { registerConnect } from "./index";

const ui = vi.hoisted(() => ({
  commands: new Map<string, (arg?: unknown) => unknown>(),
  ran: [] as string[],
  said: [] as string[],
  items: [] as { label: string; description: string; detail: string }[],
  pick: null as string | null,
  focus: new Set<(state: { focused: boolean }) => void>(),
  folder: "",
  env: { appName: "Visual Studio Code" },
}));

vi.mock("vscode", async (original) => {
  const actual = await original<typeof import("vscode")>();
  const say = async (text: string) => void ui.said.push(text);
  return {
    ...actual,
    env: ui.env,
    window: {
      ...actual.window,
      showInformationMessage: say,
      showWarningMessage: say,
      showErrorMessage: say,
      showQuickPick: async (items: typeof ui.items) => {
        ui.items = items;
        return items.find((item) => item.label === ui.pick);
      },
      onDidChangeWindowState: (listener: (state: { focused: boolean }) => void) => {
        ui.focus.add(listener);
        return { dispose: () => ui.focus.delete(listener) };
      },
    },
    workspace: {
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      get workspaceFolders() {
        return [{ name: "shop", index: 0, uri: actual.Uri.file(ui.folder) }];
      },
    },
    commands: {
      executeCommand: async (id: string) => void ui.ran.push(id),
      registerCommand: (id: string, run: (arg?: unknown) => unknown) => {
        ui.commands.set(id, run);
        return { dispose: () => ui.commands.delete(id) };
      },
    },
  };
});

const messages = (language: Language, area: string) =>
  JSON.parse(
    readFileSync(
      join(process.cwd(), "extension", "l10n", "src", `${area}.${language}.json`),
      "utf8",
    ),
  ) as Record<string, string>;
const CATALOG = {
  en: { ...messages("en", "connect"), ...messages("en", "editor") },
  ko: { ...messages("ko", "connect"), ...messages("ko", "editor") },
};

const TRUST = "Needs attention: trust the hooks in Codex (/hooks)";
const WAITS =
  'A Cursor window that was open before Connect may need a reload before LEMON records its conversations: run "Developer: Reload Window" there.';
const KEPT = ["HOME", "USERPROFILE", "CODEX_HOME"] as const;

let base = "";
let kept: (string | undefined)[] = [];
let language: Language = "en";
/** What VS Code keeps of the extension between runs. */
let stored = new Map<string, unknown>();
/** What the host answers. */
let host: { hooks?: HooksHeard; sessions: Partial<Session>[] };
let changes = new Set<() => void>();
let open: { dispose(): void }[] = [];

/** Starts the extension's part in a window, as `activate` does. */
function start(): void {
  const lemon = {
    context: {
      globalState: {
        get: (key: string, fallback?: unknown) => (stored.has(key) ? stored.get(key) : fallback),
        update: async (key: string, value: unknown) => {
          await Promise.resolve();
          if (value === undefined) stored.delete(key);
          else stored.set(key, value);
        },
      },
    },
    log: { line: () => undefined },
    l10n: {
      t: (key: string, args?: Record<string, string | number>) =>
        translate(CATALOG[language], CATALOG.en, key, args, language),
    },
    service: {
      currentRoot: () => join(base, "root"),
      stateList: () => [{ workspace: { id: "ws-1" } }],
      onDidChange: (listener: () => void) => {
        changes.add(listener);
        return { dispose: () => changes.delete(listener) };
      },
      journal: {
        call: async (method: string) =>
          method === "journal.status"
            ? { seq: 1, ...(host.hooks ? { hooks: host.hooks } : {}) }
            : { sessions: host.sessions },
      },
    },
  } as unknown as Lemon;
  open.push(...registerCodexTrust(lemon), ...registerConnect(lemon));
}
/** Ends the window; what it stored stays. */
function stop(): void {
  for (const part of open.splice(0)) part.dispose();
}
const run = async (id: string) => {
  await ui.commands.get(id)?.();
};
/** What the quick pick says of an agent; `choose` picks that agent. */
async function line(label: string, choose = false): Promise<string[]> {
  ui.pick = choose ? label : null;
  await run("lemon.connectAgent");
  const item = ui.items.find((i) => i.label === label);
  return item ? [item.description, item.detail] : [];
}
const labels = (banner: Banner | null) => banner?.actions.map((a) => a.label.text);
/** The person comes back to this window. */
const focus = () => {
  for (const listener of [...ui.focus]) listener({ focused: true });
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "lemon-commands-"));
  kept = KEPT.map((name) => process.env[name]);
  process.env.HOME = process.env.USERPROFILE = join(base, "home");
  process.env.CODEX_HOME = join(base, "codex");
  ui.folder = join(base, "shop");
  for (const name of ["home", "codex", "root", "shop"]) mkdirSync(join(base, name));
  ui.commands.clear();
  [ui.ran, ui.said, ui.items] = [[], [], []];
  ui.env.appName = "Visual Studio Code";
  language = "en";
  stored = new Map();
  changes = new Set();
  host = { hooks: { "claude-code": null, codex: null, cursor: null }, sessions: [] };
});
afterEach(() => {
  stop();
  KEPT.forEach((name, i) => {
    if (kept[i] === undefined) delete process.env[name];
    else process.env[name] = kept[i];
  });
  rmSync(base, { recursive: true, force: true });
});

describe("DF9: Codex runs no hook of LEMON until the person trusts it", () => {
  it("the quick pick and the banner say so until the first hook, whichever channel told the session", async () => {
    start();
    expect(await line("Codex")).toEqual(["Not connected", "Connect"]);
    expect(await line("Codex", true)).toEqual(["Not connected", "Connect"]);
    expect(existsSync(join(base, "codex", "hooks.json"))).toBe(true);
    expect(await line("Codex")).toEqual([TRUST, "Disconnect"]);
    expect(codexTrustBanner()?.id).toBe("codexTrust");
    language = "ko";
    expect(await line("Codex")).toEqual([
      "확인 필요: Codex에서 훅을 신뢰하세요 (/hooks)",
      "연결 해제",
    ]);
    language = "en";

    // A hook of an earlier Connect is not the one that is waited for; Claude Code's says nothing.
    host.hooks = { "claude-code": Date.now() + 1000, codex: Date.now() - 60_000, cursor: null };
    expect(await line("Codex")).toEqual([TRUST, "Disconnect"]);
    // The daemon told LEMON of the session first, so its origin stays `transcript`.
    host.sessions = [{ tool: "codex", origin: "transcript", updated: Date.now() + 1000 }];
    host.hooks = { "claude-code": null, codex: Date.now() + 1000, cursor: null };
    expect(await line("Codex")).toEqual(["Connected", "Disconnect"]);
    expect(codexTrustBanner()).toBeNull();

    // Another program that writes the same file is no new Connect.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(base, "codex", "hooks.json"), later, later);
    expect(await line("Codex")).toEqual(["Connected", "Disconnect"]);
    expect(codexTrustBanner()).toBeNull();

    // Choosing it still disconnects.
    await line("Codex", true);
    expect(await line("Codex")).toEqual(["Not connected", "Connect"]);
  });

  it("the agents of the start screen say of Codex what the quick pick says of it", async () => {
    start();
    /** What the quick pick says, which looks at the hooks first, and what the start screen says. */
    const both = async () => {
      const picked = (await line("Codex"))[0];
      const actions = new Actions(
        ...([{}, {}, {}, {}, {}, {}, {}] as unknown as ConstructorParameters<typeof Actions>),
      );
      const row = (await actions.startTools(false)).find(({ tool }) => tool === "codex");
      const said = row?.connected ? (row.attention?.text ?? "Connected") : "Not connected";
      return [picked, said];
    };
    vi.stubEnv("LEMON_EXTERNAL_PROVIDERS", "off");
    expect(await both()).toEqual(["Not connected", "Not connected"]);
    await line("Codex", true);
    expect(await both()).toEqual([TRUST, TRUST]);
    // Done takes the banner away, not what waits.
    await run(String(doneCommand([codexTrustBanner() as Banner], "codexTrust")));
    expect(await both()).toEqual([TRUST, TRUST]);
    host.hooks = { "claude-code": null, codex: Date.now() + 1000, cursor: null };
    expect(await both()).toEqual(["Connected", "Connected"]);
    vi.unstubAllEnvs();
  });

  it("Done takes the banner away and leaves the line of the quick pick", async () => {
    start();
    await line("Codex", true);
    await line("Codex");
    const done = doneCommand([codexTrustBanner() as Banner], "codexTrust");
    await run(String(done));
    expect(codexTrustBanner()).toBeNull();
    expect(await line("Codex")).toEqual([TRUST, "Disconnect"]);
  });

  it("a host from before the field is asked for a session a hook opened", async () => {
    delete host.hooks;
    start();
    await line("Codex", true);
    host.sessions = [
      { tool: "codex", origin: "transcript", updated: Date.now() + 1000 },
      { tool: "cursor", origin: "hook", updated: Date.now() + 1000 },
      { tool: "codex", origin: "hook", updated: Date.now() - 60_000 },
    ];
    expect(await line("Codex")).toEqual([TRUST, "Disconnect"]);
    host.sessions.push({ tool: "codex", origin: "hook", updated: Date.now() + 1000 });
    expect(await line("Codex")).toEqual(["Connected", "Disconnect"]);
    expect(codexTrustBanner()).toBeNull();
  });
});

describe("CN18: an open Cursor window may not have read the hooks", () => {
  it("Connect Cursor says so until the first hook of Cursor", async () => {
    start();
    expect(cursorReloadBanner()).toBeNull();
    await run("lemon.connectCursor");
    expect(ui.said).toEqual(["Connected Cursor. An open Cursor window may need a reload."]);
    expect(cursorReloadBanner()?.text.text).toBe(WAITS);
    // In VS Code no button may promise to reload Cursor.
    expect(labels(cursorReloadBanner())).toEqual(["Done"]);
    language = "ko";
    expect(cursorReloadBanner()?.text.text).toContain("Cursor 창은 다시 로드하기 전까지");
    expect(labels(cursorReloadBanner())).toEqual(["완료"]);
    language = "en";

    // The hooks of an earlier Connect, and those of the other agents, do not end it. The window
    // sees it when the person comes back to it, whichever folder the hook came from.
    host.hooks = { "claude-code": Date.now() + 1000, codex: null, cursor: Date.now() - 60_000 };
    await vi.waitFor(() => expect(ui.focus.size).toBeGreaterThan(0));
    focus();
    await new Promise((done) => setTimeout(done, 50));
    expect(cursorReloadBanner()).not.toBeNull();
    // It stands after a reload that did not load the hooks here.
    stop();
    start();
    expect(cursorReloadBanner()?.text.text).toBe(WAITS);
    host.hooks.cursor = Date.now() + 1000;
    focus();
    await vi.waitFor(() => expect(cursorReloadBanner()).toBeNull());
    expect(stored.size).toBe(0);

    // Connect that changes nothing brings it back no more.
    await run("lemon.connectCursor");
    expect(ui.said.at(-1)).toBe("Cursor is already connected.");
    expect(cursorReloadBanner()).toBeNull();
  });

  it.each(["Cursor", "Grok Build"])(
    "in %s it has the button, which reloads this window once",
    async (app) => {
      ui.env.appName = app;
      start();
      await run("lemon.connectCursor");
      const banner = cursorReloadBanner() as Banner;
      expect(labels(banner)).toEqual(["Reload Window", "Done"]);
      expect(doneCommand([banner], "cursorReload")).toBe("lemon.cursorReloadDone");
      await run(String(banner.actions[0]?.command));
      expect(ui.ran).toEqual(["workbench.action.reloadWindow"]);
      // What the window stored before it went: the notice does not come back.
      expect(stored.size).toBe(0);
      stop();
      start();
      expect(cursorReloadBanner()).toBeNull();
    },
  );

  it("Done and Disconnect take it back, and the next Connect shows it again", async () => {
    start();
    await run("lemon.connectCursor");
    await run("lemon.cursorReloadDone");
    expect(cursorReloadBanner()).toBeNull();
    await run("lemon.disconnectCursor");
    await run("lemon.connectCursor");
    expect(cursorReloadBanner()).not.toBeNull();
    await run("lemon.disconnectCursor");
    await vi.waitFor(() => expect(cursorReloadBanner()).toBeNull());
  });

  it("a host from before the field is asked for a session a hook opened", async () => {
    delete host.hooks;
    host.sessions = [{ tool: "cursor", origin: "transcript", updated: Date.now() + 1000 }];
    start();
    await run("lemon.connectCursor");
    focus();
    await new Promise((done) => setTimeout(done, 50));
    expect(cursorReloadBanner()).not.toBeNull();
    stop();
    start();
    host.sessions.push({ tool: "cursor", origin: "hook", updated: Date.now() + 1000 });
    focus();
    await vi.waitFor(() => expect(cursorReloadBanner()).toBeNull());
  });

  it("a hook that arrives within 5 s of the last look is not lost", async () => {
    start();
    await run("lemon.connectCursor");
    await new Promise((done) => setTimeout(done, 50));
    vi.useFakeTimers();
    try {
      for (const changed of [...changes]) changed();
      host.hooks = { "claude-code": null, codex: null, cursor: Date.now() + 1000 };
      for (const changed of [...changes]) changed();
      expect(cursorReloadBanner()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      vi.useRealTimers();
      await vi.waitFor(() => expect(cursorReloadBanner()).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});

it("the two commands of the notice are contributed and not in the palette", () => {
  const manifest = JSON.parse(
    readFileSync(join(process.cwd(), "extension", "package.json"), "utf8"),
  ) as {
    contributes: {
      commands: { command: string }[];
      menus: { commandPalette: { command: string; when: string }[] };
    };
  };
  for (const command of ["lemon.reloadForHooks", "lemon.cursorReloadDone"]) {
    expect(manifest.contributes.commands.filter((c) => c.command === command)).toHaveLength(1);
    expect(manifest.contributes.menus.commandPalette.filter((c) => c.command === command)).toEqual([
      { command, when: "false" },
    ]);
  }
  expect(vscode.env.appName).toBe("Visual Studio Code");
});
