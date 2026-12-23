// The VS Code suite of desktop sessions (docs/extension.md section 15.6: RM12). A second
// `lemon-host serve` on loopback, with its own root, is paired as `desktop` with the suite's root
// through the extension's pairing calls. Its stand-in session (section 7.9) asks for an approval;
// the window lists the session under desktop, keeps it while the link is cut (the banner of
// `remote-reconnecting-*.png`) and approves it once desktop is back. Synthetic data only: no model
// is called, and the link never leaves 127.0.0.1.
import * as assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { HostClient } from "../../src/client";
import { editingNowOf } from "../../src/codelens";
import type { LemonApi } from "../../src/extension";
import { activeRemote } from "../../src/remote";
import {
  DESKTOP,
  LAPTOP,
  desktopProfile,
  hostRunner,
  pairAdd,
  pairCode,
  pairDesktop,
  pairRemove,
} from "../../src/remote/pair";
import type { Approval } from "../../src/shared/session";
import type { HostView, SessionRow } from "../../src/shared/messages";
import { freshRoot } from "./hostRoot";
import { standInScenario } from "./session.test";
import {
  SHOT_LANGUAGES,
  THEME_KEYS,
  capture,
  currentLook,
  restoreLook,
  setLanguage,
  setTheme,
  shotsWanted,
  sizeWindow,
} from "./shots";

export const suite = "real";
const LOOPBACK = "127.0.0.1";

async function lemonApi(): Promise<LemonApi> {
  const extension = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  assert.ok(extension);
  return extension.isActive ? extension.exports : extension.activate();
}

async function waitFor<T>(
  label: string,
  get: () => T | undefined | Promise<T | undefined>,
  timeout = 20_000,
): Promise<T> {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await get();
    if (value !== undefined) return value;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${label}.`);
    await delay(100);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * Removes a folder that holds a git checkout. Git writes its objects read-only, and on Windows the
 * rmSync of VS Code's Node cannot remove a read-only file (EPERM on the folder), so every file is
 * made writable first.
 */
function removeFolder(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) chmodSync(join(entry.parentPath, entry.name), 0o666);
  rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
}

/** The files of the project that only desktop has: enough for the map of its session to draw. */
const CHECKOUT: Record<string, string> = {
  "README.md": "# checkout\n\nTakes the payments of the shop and gives refunds.\n",
  "src/index.ts":
    'export { pay } from "./payments/pay";\nexport { refund } from "./refunds/refund";\n',
  "src/payments/pay.ts":
    'import { charge } from "./card";\n\nexport const pay = (cents: number) => charge(cents);\n',
  "src/payments/card.ts":
    "/** What the card is charged; a refund charges less than nothing. */\nexport const charge = (cents: number) => ({ cents });\n",
  "src/refunds/refund.ts":
    'import { charge } from "../payments/card";\n\nexport const refund = (cents: number) => charge(-cents);\n',
};

/** A git checkout that only desktop has, with one synthetic commit. */
export function desktopCheckout(dir: string): string {
  const repo = join(dir, "checkout");
  mkdirSync(repo);
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  for (const [path, content] of Object.entries(CHECKOUT)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git("add", "-A");
  git(
    "-c",
    "user.name=Mina",
    "-c",
    "user.email=mina@example.invalid",
    "commit",
    "-q",
    "-m",
    "Take payments and give refunds",
  );
  return repo;
}

/** The window has read the map of the selected session's project: no "Reading the project…". */
export async function mapRead(lemon: LemonApi): Promise<void> {
  await waitFor("the map of the selected session's project", () => {
    void lemon.window.refresh();
    return lemon.window.state.miniMap?.graph.nodes.length ? true : undefined;
  });
}

/** desktop's own `lemon-host serve`, with the suite's stand-in agents, and a local client to it. */
async function serveDesktop(binary: string, root: string, agents: string) {
  const child: ChildProcess = spawn(binary, ["serve", "--root", root], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", LEMON_AGENT_BIN_DIR: agents },
  });
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const client = new HostClient({ binary, root });
  const call = (method: string, params: Record<string, unknown> = {}) =>
    client.call(method, params) as Promise<any>;
  await waitFor("desktop's host", async () => {
    try {
      return (await call("hello")) as unknown;
    } catch {
      return undefined;
    }
  });
  return {
    call,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => child.kill(), 3000);
        await call("shutdown").catch(() => child.kill());
        await ended;
        clearTimeout(timer);
      }
      await client.close();
    },
  };
}

const desktopView = (lemon: LemonApi): HostView | undefined =>
  lemon.window.state.hosts.find((host) => host.id === DESKTOP);

async function hostState(lemon: LemonApi, state: HostView["state"], timeout = 30_000) {
  return waitFor(
    `desktop ${state}`,
    () => {
      const view = desktopView(lemon);
      return view?.state === state ? view : undefined;
    },
    timeout,
  );
}

/**
 * Saves the session window of the desktop session in dark, light and high contrast, in English and
 * Korean, through the one capture module (./shots.ts): `paint` brings the window to the state of
 * the screen, and each shot waits until the session webview answers in its language.
 */
async function shootLooks(lemon: LemonApi, screen: string, paint: () => Promise<void>) {
  const look = currentLook();
  try {
    for (const key of THEME_KEYS) {
      await setTheme(key);
      for (const lang of SHOT_LANGUAGES) {
        await setLanguage(lemon, lang);
        await paint();
        await lemon.window.painted();
        await capture(lemon, `${screen}-${key}-${lang}`, { views: ["session"], language: lang });
      }
    }
  } finally {
    await restoreLook(look);
  }
}

export const tests: [string, () => Promise<void>][] = [
  [
    "RM12 a second host on loopback paired as desktop: its stand-in session listed under desktop, kept through a cut link, approved from the window",
    async () => {
      const lemon = await lemonApi();
      // The laptop's list holds only this test's sessions: a host root of its own (./hostRoot.ts).
      if (shotsWanted()) await freshRoot(lemon, "remote");
      const laptopRoot = process.env.LEMON_TEST_ROOT;
      const binary = process.env.LEMON_TEST_HOST_BIN;
      const standIn = process.env.LEMON_TEST_STANDIN;
      assert.ok(laptopRoot && binary && standIn, "the real suite of tests/ext/vscode.mjs");
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "lemon-remote-")));
      const desktopRoot = join(dir, "desktop-root");
      mkdirSync(desktopRoot, { mode: 0o700 });
      const repo = desktopCheckout(dir);
      const run = hostRunner(binary);
      let desktop: Awaited<ReturnType<typeof serveDesktop>> | null = null;
      let session: number | null = null;
      let failed: unknown = undefined;
      const shoot = shotsWanted();
      try {
        lemon.window.open();
        await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
        // Pairing, the way lemon.pairDesktop and lemon.acceptLaptop run it.
        const port = await freePort();
        const laptopCode = await pairCode(run, laptopRoot, LOOPBACK, port);
        const accepted = await pairAdd(run, desktopRoot, {
          name: LAPTOP,
          code: laptopCode.code,
          expect: "client",
        });
        assert.ok(accepted.code, "desktop gives the code to paste on the laptop");
        const joined = await pairDesktop(run, laptopRoot, accepted.code);
        assert.equal(joined.label, DESKTOP);
        assert.equal(desktopProfile(laptopRoot)?.name, DESKTOP);

        desktop = await serveDesktop(binary, desktopRoot, join(standIn, "bin"));
        const workspace = (await desktop.call("journal.open", { root: repo })) as { id: string };
        standInScenario("codex", [
          { expect: "user" },
          { approve: {} },
          { write: { path: "docs/refunds.md", text: "Refunds go back to the card that paid.\n" } },
          // The turn goes on until the person's next message: the file opens here meanwhile.
          { expect: "steer" },
          { result: "Done." },
          { expect: "user" },
        ]);
        const started = (await desktop.call("session.start", {
          workspace: workspace.id,
          tool: "codex",
          mode: "direct",
          prompt: "Describe how refunds work",
          tools: { edit: "ask", bash: "ask", web: "ask" },
          change: "rm12-start",
        })) as { session: number };
        session = started.session;
        const id = started.session;
        const pending = await waitFor("the stand-in's approval on desktop", async () => {
          const list = (await desktop?.call("approval.list", { state: "pending" })) as {
            approvals: Approval[];
          };
          return list.approvals.find((approval) => approval.session === id);
        });

        // The window lists the session under desktop and shows its card.
        const connected = await hostState(lemon, "connected");
        assert.equal(connected.fingerprint, joined.fingerprint);
        const row = await waitFor("the desktop session in the list", () =>
          lemon.window.state.sessions.find(
            (item: SessionRow) => item.host === DESKTOP && item.session.id === id,
          ),
        );
        assert.equal(row.session.host, DESKTOP, "desktop's record, under the host ID desktop");
        assert.ok(
          lemon.window.state.workspaces.some(
            (item) => item.host === DESKTOP && item.workspace.id === workspace.id,
          ),
        );
        lemon.window.open({ selection: { host: DESKTOP, session: id } });
        const selected = await waitFor("the desktop card in the window", () => {
          const current = lemon.window.state.selected;
          return current?.host === DESKTOP &&
            current.session.id === id &&
            current.approvals.some((item) => item.id === pending.id && item.state === "pending")
            ? current
            : undefined;
        });
        assert.equal(selected.uncertain, null);

        if (shoot) {
          await vscode.commands.executeCommand("notifications.clearAll");
          await sizeWindow();
          await vscode.commands.executeCommand("workbench.action.closeSidebar");
          await shootLooks(lemon, "remote-connected", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await hostState(lemon, "connected");
            // Every look has the model in the window's state. The header names it when its line has
            // room: the model is the first to leave a full one (section 6.4, headerFit.ts; F13).
            await waitFor("the desktop session's model in the window", () => {
              const current = lemon.window.state.selected;
              return current?.host === DESKTOP && current.session.id === id && current.session.model
                ? true
                : undefined;
            });
            await mapRead(lemon);
          });
        }

        // desktop stops dialing the laptop (its pairing removed): the link is lost, the window
        // keeps what it loaded, and nothing is sent while desktop does not answer.
        await pairRemove(run, desktopRoot, LAPTOP);
        const lost = await hostState(lemon, "lost");
        assert.ok(lost.lostAt !== null);
        assert.equal(lemon.window.state.selected?.session.id, id);
        await lemon.window.receive({
          type: "approve",
          host: DESKTOP,
          approval: pending.id,
          decision: "allow",
        });
        const still = (await desktop.call("approval.list", { state: "pending" })) as {
          approvals: Approval[];
        };
        assert.ok(
          still.approvals.some((item) => item.id === pending.id),
          "no approval is sent while desktop is away",
        );
        assert.equal(lemon.window.state.selected?.uncertain, null);
        if (shoot) {
          await shootLooks(lemon, "remote-reconnecting", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await hostState(lemon, "lost");
          });
        }

        // desktop dials again; the window catches up and approves.
        await pairAdd(run, desktopRoot, { name: LAPTOP, code: laptopCode.code, expect: "client" });
        await vscode.commands.executeCommand("lemon.retryLink");
        await hostState(lemon, "connected", 45_000);
        const back = await waitFor(
          "the marker of the return",
          () => desktopView(lemon)?.back ?? undefined,
        );
        assert.ok(back.awayMs > 0);
        await waitFor("the card back on", () =>
          lemon.window.state.selected?.approvals.some(
            (item) => item.id === pending.id && item.state === "pending",
          )
            ? true
            : undefined,
        );
        // Another tab covers the session window: Follow goes on without it, in the active group
        // (section 6.8).
        const cover = join(dir, "notes.txt");
        writeFileSync(cover, "Notes of the person\n");
        await vscode.window.showTextDocument(vscode.Uri.file(cover), {
          viewColumn: lemon.window.viewColumn!,
          preview: false,
        });
        assert.equal(lemon.window.viewColumn, undefined, "the session window is hidden");
        await lemon.window.receive({
          type: "approve",
          host: DESKTOP,
          approval: pending.id,
          decision: "allow",
        });
        await waitFor("desktop to apply the approval", async () => {
          const list = (await desktop?.call("approval.list", {})) as { approvals: Approval[] };
          return list.approvals.find((item) => item.id === pending.id)?.state === "approved"
            ? true
            : undefined;
        });
        await waitFor("the stand-in to write on desktop", () => {
          try {
            return readFileSync(join(repo, "docs/refunds.md"), "utf8");
          } catch {
            return undefined;
          }
        }).then((text) => assert.equal(text, "Refunds go back to the card that paid.\n"));
        // The file is not on this computer: it opens as a read-only document of desktop's version,
        // its lines highlighted, with the one row of lenses that says what is edited (FW8).
        assert.ok(lemon.window.following(row.session), "follow is on for a driven desktop session");
        const followed = await waitFor("the followed file of desktop", () =>
          vscode.window.visibleTextEditors.find(
            (item) =>
              item.document.uri.scheme === "lemon-version" &&
              item.document.uri.path === "/docs/refunds.md",
          ),
        );
        const { uri } = followed.document;
        assert.match(uri.query, new RegExp(`^ws=${workspace.id}&v=\\d+&side=after&host=desktop$`));
        assert.equal(followed.document.getText(), "Refunds go back to the card that paid.\n");
        await waitFor("its lines marked as edited now", () => editingNowOf(uri.toString()));
        const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>(
          "vscode.executeCodeLensProvider",
          uri,
        );
        const titles = lenses.map((lens) => lens.command?.title ?? "");
        assert.deepEqual(titles.slice(0, 3), ["Why?", "Diff", "Revert this edit"]);
        assert.match(titles[3] ?? "", /^● Codex · .*Editing (docs\/)?refunds\.md$/);
        assert.equal(titles.length, 4, titles.join(" | "));
        // The turn on desktop ends: the row stays, and says `Editing` no more (section 6.3).
        await lemon.window.receive({
          type: "send",
          host: DESKTOP,
          session: id,
          text: "That is all.",
        });
        await waitFor("the row of desktop's file without Editing", async () => {
          const after = await vscode.commands.executeCommand<vscode.CodeLens[]>(
            "vscode.executeCodeLensProvider",
            uri,
          );
          const row = after[3]?.command?.title;
          return row?.startsWith("● Codex") && !row.includes("Editing ") ? true : undefined;
        });
        // Diff opens the two versions of desktop.
        const diff = lenses[1]!.command!;
        await vscode.commands.executeCommand(diff.command, ...(diff.arguments ?? []));
        const sides = await waitFor("the diff of desktop's version", () => {
          const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
          return input instanceof vscode.TabInputTextDiff ? input : undefined;
        });
        assert.equal(sides.modified.toString(), uri.toString());
        assert.match(sides.original.query, /side=before&host=desktop$/);
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        // Open, on a file no session changed: the file as it is on desktop, read over the link. An
        // older desktop host has no journal.file and gives the version it stored, or says it has none.
        await lemon.window.receive({
          type: "openFile",
          host: DESKTOP,
          workspace: workspace.id,
          tree: "",
          path: "README.md",
        });
        const readme = await waitFor("desktop's README.md", () =>
          vscode.window.visibleTextEditors.find(
            ({ document }) =>
              document.uri.scheme === "lemon-version" && document.uri.path === "/README.md",
          ),
        );
        assert.match(readme.document.uri.query, /&side=after&host=desktop$/);
        if (activeRemote()?.link.methods.includes("journal.file")) {
          assert.match(readme.document.uri.query, /&v=now&/);
          assert.equal(readme.document.getText(), CHECKOUT["README.md"]);
        } else assert.ok(readme.document.getText().trim(), "a text, or the sentence that says why");
        await waitFor("the approval shown as decided", () =>
          lemon.window.state.selected?.approvals.some(
            (item) => item.id === pending.id && item.state === "approved",
          )
            ? true
            : undefined,
        );
      } catch (error) {
        failed = error;
        throw error;
      } finally {
        // The next test starts from the state before RM12: no desktop session selected, no
        // desktop paired, desktop gone from the window. Each step runs; the first that fails
        // fails RM12 unless the test itself already failed, whose error then stands.
        const left: string[] = [];
        const step = async (what: string, act: () => unknown) => {
          try {
            await act();
          } catch (error) {
            left.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
          }
        };
        await step("the shot state", () => lemon.window.captureState(null));
        await step("no desktop selection", () => {
          if (lemon.window.state.selected?.host === DESKTOP) lemon.window.select(null);
        });
        await step("no document of desktop left open", async () => {
          const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
          const opened = tabs.filter(
            ({ input }) =>
              input instanceof vscode.TabInputText &&
              (input.uri.scheme === "lemon-version" || input.uri.path.endsWith("/notes.txt")),
          );
          if (opened.length) await vscode.window.tabGroups.close(opened);
        });
        if (desktop && session !== null) {
          const stopping = session;
          await step("the desktop session stopped", () =>
            desktop?.call("session.stop", { session: stopping, change: "rm12-stop" }),
          );
        }
        // Unpaired on both sides: the extension drops desktop at its next scan (5 s).
        await step("the laptop's pairing removed", () => pairRemove(run, laptopRoot, DESKTOP));
        await step("desktop's pairing removed", () => pairRemove(run, desktopRoot, LAPTOP));
        await step("desktop gone from the window", async () => {
          await waitFor("desktop gone from the window", () =>
            desktopView(lemon) ||
            lemon.window.state.sessions.some((item: SessionRow) => item.host === DESKTOP)
              ? undefined
              : true,
          );
          assert.equal(desktopProfile(laptopRoot), null, "no desktop paired on the laptop");
          assert.notEqual(lemon.window.state.selected?.host, DESKTOP, "no desktop selection");
        });
        await step("desktop's host stopped", () => desktop?.stop());
        // Windows releases the files of a process a moment after it ended: the same removal as
        // tests/ext/support removeTree, after every process of desktop was stopped.
        await step("the temporary folder removed", () => removeFolder(dir));
        if (left.length && failed === undefined)
          throw new Error(`RM12 left state behind: ${left.join("; ")}`);
        if (left.length) console.error(`RM12 cleanup after a failure: ${left.join("; ")}`);
      }
    },
  ],
];
