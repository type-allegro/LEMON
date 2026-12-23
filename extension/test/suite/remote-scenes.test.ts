// Scenes of desktop in the session window that remote.test.ts (RM12) does not save (docs/extension.md
// sections 15.4 to 15.6 and 6.7): the list with the DESKTOP group beside LOCAL, the desktop session with
// its approval card while desktop answers (the README's remote screenshot), an Approve sent as the
// link dropped (the card says the write may or may not have arrived), the `Back at … missed` marker
// after the return, a file of desktop that Follow opened (highlight and lens row, section 6.8),
// desktop's Project Map tab, the map page of the desktop session in the window with what its side
// panel leads to, desktop's Impact tab while the link is down (Confirm and Change… off),
// and the pairing input of `LEMON: Accept a laptop`. Each is shot in dark, light and hc, in English and Korean, as <screen>-<state>-<theme>-<lang>.png (./shots.ts `capture`).
//
// A second `lemon-host serve` on loopback with its own root is desktop (as in RM12); the suite's
// stand-in Codex asks for an approval on it. The link is cut without a network: desktop's process
// is frozen (NtSuspendProcess, or SIGSTOP), its one call in flight passes 35 s and the link counts
// as lost. The link keeps one call in flight (the watch's journal.wait of 1 s), so an Approve sent
// to a frozen desktop waits behind it and never leaves the laptop; the product writes the Approve it
// sends into the link's store and replays that write after the next hello, so the scene puts that
// write into the store (the state the card and the CONNECTION rows read) rather than racing a
// 3 ms reply. Desktop is then thawed and gets a second session at once: the events of that session
// are the ones the laptop missed, and the replayed Approve is applied.
// Synthetic data only: no model is called, and the link never leaves 127.0.0.1.
import * as assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import { HostClient } from "../../src/client";
import { editingNowOf } from "../../src/codelens";
import { lensServed } from "../../src/editor";
import { activeChangesPanels, activeImpactPanels } from "../../src/changes";
import { activeRemote } from "../../src/remote";
import type { LemonApi } from "../../src/extension";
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
import type { HostView, MapTabState, SessionRow } from "../../src/shared/messages";
import type { Approval } from "../../src/shared/session";
import {
  folder,
  hostBinary,
  record,
  root,
  shootScenes,
  standIn,
  until,
  type Scene,
} from "./scenes";
import { desktopCheckout, mapRead } from "./remote.test";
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
import { clickIn, type LemonView } from "./webviews";
import { lemonApi, waitFor } from "./window.test";

export const suite = "scenes-remote";
const LOOPBACK = "127.0.0.1";
const LOCAL_SESSION = "remote-scenes-local-session-0001";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Stops (`on`) or continues a process this suite started: it neither answers nor ends. */
function freeze(pid: number, on: boolean): Promise<void> {
  if (process.platform !== "win32") {
    process.kill(pid, on ? "SIGSTOP" : "SIGCONT");
    return Promise.resolve();
  }
  const call = on ? "NtSuspendProcess" : "NtResumeProcess";
  const script =
    `$s='[DllImport("ntdll.dll")] public static extern int ${call}(IntPtr h);';` +
    `Add-Type -MemberDefinition $s -Name Freezer -Namespace Scenes;` +
    `$p=[System.Diagnostics.Process]::GetProcessById(${pid});` +
    `[void][Scenes.Freezer]::${call}($p.Handle)`;
  return new Promise((resolve, reject) =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true },
      (error) => (error ? reject(error) : resolve()),
    ),
  );
}

/** desktop's own `lemon-host serve`, with the suite's stand-in agents, and a local client to it. */
async function serveDesktop(binary: string, rootDir: string, agents: string) {
  const child: ChildProcess = spawn(binary, ["serve", "--root", rootDir], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", LEMON_AGENT_BIN_DIR: agents },
  });
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const client = new HostClient({ binary, root: rootDir });
  const call = (method: string, params: Record<string, unknown> = {}) =>
    client.call(method, params) as Promise<any>;
  await until("desktop's host", async () => {
    try {
      return (await call("hello")) as unknown;
    } catch {
      return undefined;
    }
  });
  return {
    pid: child.pid!,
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

/** The file the followed desktop session edits: each edit gives it another limit. */
const RETRY = "src/checkout/retry.ts";
const retryText = (limit: number) =>
  [
    "// Retries a checkout call that failed.",
    'import { send } from "./send";',
    "",
    "export interface Attempt {",
    "  id: string;",
    "  tries: number;",
    "}",
    "",
    "export async function retry(attempt: Attempt): Promise<boolean> {",
    `  const limit = ${limit};`,
    `  const wait = ${limit * 50};`,
    "  while (attempt.tries < limit) {",
    "    attempt.tries += 1;",
    "    if (await send(attempt.id)) return true;",
    "    await new Promise((resolve) => setTimeout(resolve, wait));",
    "  }",
    "  return false;",
    "}",
    "",
  ].join("\n");

/** The files around it, so that desktop's Project Map and Impact tabs have something to draw. */
const AROUND: Record<string, string> = {
  "src/checkout/send.ts":
    "export async function send(id: string): Promise<boolean> {\n  return id.length > 0;\n}\n",
  "src/checkout/submit.ts":
    'import { retry } from "./retry";\n\nexport const submit = (id: string) => retry({ id, tries: 0 });\n',
  "src/orders/place.ts":
    'import { submit } from "../checkout/submit";\n\nexport const place = (id: string) => submit(id);\n',
  "src/app.ts": 'import { place } from "./orders/place";\n\nvoid place("order-1");\n',
};

/** What sends the hooks of a Claude Code session of desktop to its host. */
const hooksOf =
  (rootDir: string, cwd: string, session: string) =>
  (phase: "pre" | "post", name: string, extra: Record<string, unknown>) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(
        hostBinary,
        ["record", "--root", rootDir, "--source", "claude-code", "--phase", phase],
        {
          stdio: ["pipe", "ignore", "ignore"],
          windowsHide: true,
          env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
        },
      );
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error(`${name} on desktop: exit ${code}`)),
      );
      child.stdin.on("error", () => undefined);
      child.stdin.end(
        JSON.stringify({
          session_id: session,
          hook_event_name: name,
          cwd,
          ...extra,
        }),
      );
    });

const RISKY = "Update the exchange rates";
/** A session of desktop with two risks: hooks only, no command of it runs. */
async function risksOnDesktop(rootDir: string, cwd: string): Promise<void> {
  const send = hooksOf(rootDir, cwd, "remote-scenes-desktop-risks-0001");
  await send("post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
  await send("post", "UserPromptSubmit", { prompt: RISKY });
  for (const command of ["curl -fsS https://rates.example.invalid/latest.json", "cat .env"])
    await send("post", "PostToolUse", {
      tool_name: "Bash",
      tool_input: { command },
      tool_response: { stdout: "", stderr: "", interrupted: false },
    });
}

/** A Claude Code session of desktop notes what it assumed about the file (section 5.9). */
async function noteOnDesktop(rootDir: string, cwd: string): Promise<void> {
  const send = hooksOf(rootDir, cwd, "remote-scenes-desktop-note-0001");
  await send("post", "SessionStart", { source: "startup", model: "claude-sonnet-5" });
  await send("post", "UserPromptSubmit", { prompt: "Check the retry limit" });
  const note = ["--key retry-limit", "--value 3", '--why "The API allows three tries"'];
  await send("post", "PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: `lemon-host note ${note.join(" ")} --paths ${RETRY}` },
    tool_response: {
      stdout: "Noted assumption: retry-limit = 3\n",
      stderr: "",
      interrupted: false,
    },
  });
}

/**
 * Waits until the files of desktop that are shown were given their lenses in `language`, then a
 * moment for VS Code to draw them: until then it keeps the ones it drew in the language before.
 */
async function versionLensesIn(language: "en" | "ko"): Promise<void> {
  const shown = vscode.window.visibleTextEditors.filter(
    ({ document }) => document.uri.scheme === "lemon-version",
  );
  for (const { document } of shown)
    await waitFor(`the lenses of ${document.uri.path} in ${language}`, () =>
      lensServed.byUri.get(document.uri.toString())?.language === language ? true : undefined,
    );
  if (shown.length > 0) await delay(1000);
}

/**
 * Shows the state once in each of the six looks (as RM12's `shootLooks`). `shown` runs after the
 * shot was saved and fails it when the state was gone by then.
 */
async function shootLooks(
  lemon: LemonApi,
  screen: string,
  paint: () => Promise<void>,
  shown: () => void = () => {},
  view: LemonView = "session",
) {
  const look = currentLook();
  const failures: string[] = [];
  try {
    for (const key of THEME_KEYS) {
      await setTheme(key);
      for (const language of SHOT_LANGUAGES) {
        const where = `${screen}-${key}-${language}`;
        try {
          await setLanguage(lemon, language);
          await paint();
          await versionLensesIn(language);
          if (view === "session") await lemon.window.painted();
          await capture(lemon, where, { views: [view], language });
          shown();
        } catch (error) {
          failures.push(`${where}: ${error instanceof Error ? error.message : String(error)}`);
          console.log(`       scene ${where} FAILED: ${failures[failures.length - 1]}`);
        }
      }
    }
  } finally {
    await restoreLook(look);
  }
  return failures;
}

/** The pairing input of `Accept a laptop` on desktop's side: the code box before anything is typed. */
const pairingScenes: Scene[] = [
  {
    name: "remote-pair-accept-input",
    views: [],
    show: async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      void vscode.commands.executeCommand("lemon.acceptLaptop");
      await delay(1500);
    },
    hide: async () => {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      await delay(300);
    },
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "scenes of desktop: DESKTOP group in the list, an Approve sent as the link dropped, Back at … missed, the pairing input",
    async () => {
      if (!shotsWanted()) return;
      const lemon = await lemonApi();
      assert.ok(root && hostBinary && standIn, "the real-host run of tests/ext/vscode.mjs");
      const failures: string[] = [];
      try {
        await shootScenes(pairingScenes);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }

      const dir = realpathSync(mkdtempSync(join(tmpdir(), "lemon-remote-scenes-")));
      const desktopRoot = join(dir, "desktop-root");
      mkdirSync(desktopRoot, { mode: 0o700 });
      const repo = desktopCheckout(dir);
      const run = hostRunner(hostBinary);
      let desktop: Awaited<ReturnType<typeof serveDesktop>> | null = null;
      let frozen = false;
      let first: number | null = null;
      let second: number | null = null;
      let third: number | null = null;
      try {
        lemon.window.open();
        await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
        await sizeWindow();
        await vscode.commands.executeCommand("notifications.clearAll");
        await vscode.commands.executeCommand("workbench.action.closeSidebar");

        // A local session, so that the list has both groups.
        const state = await folder(lemon);
        await record(LOCAL_SESSION, "post", "SessionStart", {
          source: "startup",
          model: "claude-sonnet-5",
        });
        await record(LOCAL_SESSION, "post", "UserPromptSubmit", {
          prompt: "Explain how expenses are stored",
        });
        const localId = await until(
          "the local session",
          () =>
            [...state.sessions.values()].find((s) => s.title === "Explain how expenses are stored")
              ?.id,
        );

        // Pairing, the way lemon.pairDesktop and lemon.acceptLaptop run it.
        const port = await freePort();
        const laptopCode = await pairCode(run, root, LOOPBACK, port);
        const accepted = await pairAdd(run, desktopRoot, {
          name: LAPTOP,
          code: laptopCode.code,
          expect: "client",
        });
        assert.ok(accepted.code, "desktop gives the code to paste on the laptop");
        const joined = await pairDesktop(run, root, accepted.code);
        assert.equal(joined.label, DESKTOP);

        desktop = await serveDesktop(hostBinary, desktopRoot, join(standIn, "bin"));
        const workspace = (await desktop.call("journal.open", { root: repo })) as { id: string };
        standInScenario("codex", [
          { expect: "user" },
          { approve: {} },
          { write: { path: "docs/refunds.md", text: "Refunds go back to the card that paid.\n" } },
          { result: "Done." },
          { expect: "user" },
        ]);
        const started = (await desktop.call("session.start", {
          workspace: workspace.id,
          tool: "codex",
          mode: "direct",
          prompt: "Describe how refunds work",
          tools: { edit: "ask", bash: "ask", web: "ask" },
          change: "remote-scenes-start",
        })) as { session: number };
        first = started.session;
        const id = started.session;
        const pending = await until("the stand-in's approval on desktop", async () => {
          const list = (await desktop?.call("approval.list", { state: "pending" })) as {
            approvals: Approval[];
          };
          return list.approvals.find((approval) => approval.session === id);
        });
        assert.ok(pending, "the approval is pending on desktop");
        await hostState(lemon, "connected");
        await waitFor("the desktop session in the list", () =>
          lemon.window.state.sessions.find(
            (item: SessionRow) => item.host === DESKTOP && item.session.id === id,
          ),
        );

        // 1. LOCAL and DESKTOP in the list, the local session open.
        failures.push(
          ...(await shootLooks(lemon, "remote-desktop-group", async () => {
            lemon.window.select({ host: "local", session: localId });
            await waitFor("the local session selected", () =>
              lemon.window.state.selected?.host === "local" ? true : undefined,
            );
            await hostState(lemon, "connected");
            await mapRead(lemon);
          })),
        );

        // 2. The desktop session open while desktop answers: its CONNECTION and its approval card
        // (the README's remote screenshot, tests/ext/support/shots.mjs).
        const desktopCard = () =>
          lemon.window.state.selected?.host === DESKTOP &&
          lemon.window.state.selected.approvals.some((a) => a.id === pending.id)
            ? true
            : undefined;
        failures.push(
          ...(await shootLooks(lemon, "remote-desktop-card", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await waitFor("the desktop card", desktopCard);
            await hostState(lemon, "connected");
            await mapRead(lemon);
          })),
        );

        // 3. Approve sent, desktop frozen: nothing answers, the link is lost with an uncertain write.
        lemon.window.select({ host: DESKTOP, session: id });
        await waitFor("the desktop card", desktopCard);
        await freeze(desktop.pid, true);
        frozen = true;
        await hostState(lemon, "lost", 90_000);
        // The link keeps one call in flight (a journal.wait of 1 s), so an Approve sent now would wait
        // behind it and never leave the laptop; the product writes the Approve it sends to the link's
        // store before it sends it, and replays that write verbatim after the next hello. The
        // store holds that write now, as if the Approve had gone out as the link dropped.
        const remote = activeRemote();
        assert.ok(remote, "desktop is paired");
        const link = remote.link as unknown as {
          store: { set(write: unknown): void };
          listeners: Set<() => void>;
        };
        link.store.set({
          id: "remote-scenes-approve",
          method: "approval.decide",
          params: {
            approval: pending.id,
            decision: "allow",
            change: "remote-scenes-approve",
          },
          key: "remote-scenes-approve",
          sentAt: Date.now() - 4_000,
        });
        for (const listener of link.listeners) listener();
        await waitFor("the uncertain write on the card", () =>
          lemon.window.state.selected?.uncertain ? true : undefined,
        );
        failures.push(
          ...(await shootLooks(lemon, "remote-approve-uncertain", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await hostState(lemon, "lost", 20_000);
          })),
        );

        // 4. desktop answers again and has events the laptop did not see.
        standInScenario("codex", [
          { expect: "user" },
          { write: { path: "docs/payments.md", text: "Cards and bank transfers are accepted.\n" } },
          { result: "Done." },
          { expect: "user" },
        ]);
        await freeze(desktop.pid, false);
        frozen = false;
        const another = (await desktop.call("session.start", {
          workspace: workspace.id,
          tool: "codex",
          mode: "direct",
          prompt: "List the payment methods",
          tools: { edit: "allow", bash: "ask", web: "ask" },
          change: "remote-scenes-second",
        })) as { session: number };
        second = another.session;
        await vscode.commands.executeCommand("lemon.retryLink");
        await hostState(lemon, "connected", 60_000);
        const back = await waitFor(
          "the marker of the return",
          () => desktopView(lemon)?.back ?? undefined,
        );
        console.log(`       Back marker: away ${back.awayMs} ms, ${back.missed} events missed`);
        failures.push(
          ...(await shootLooks(lemon, "remote-back-missed", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await hostState(lemon, "connected");
            // Follow goes on with the file desktop wrote while nothing could open.
            await waitFor("the file of desktop beside the window", () =>
              vscode.window.visibleTextEditors.some(
                ({ document }) =>
                  document.uri.scheme === "lemon-version" &&
                  document.uri.path === "/docs/refunds.md",
              )
                ? true
                : undefined,
            );
          })),
        );

        for (const [path, text] of Object.entries(AROUND)) {
          mkdirSync(dirname(join(repo, path)), { recursive: true });
          writeFileSync(join(repo, path), text);
        }
        // 5. A session of desktop that edits a file on each message: Follow opens desktop's version
        // beside the window, with the edited lines highlighted and their row of lenses. The
        // highlight lasts 10 s, so each look gets an edit of its own.
        const looks = THEME_KEYS.length * SHOT_LANGUAGES.length;
        const turn = (limit: number) => [
          { expect: "user" },
          { write: { path: RETRY, text: retryText(limit) } },
          { result: `The limit is ${limit}.` },
        ];
        standInScenario("codex", [
          ...Array.from({ length: looks + 1 }, (_, i) => turn(3 + i)).flat(),
          { expect: "user" },
        ]);
        const editing = (await desktop.call("session.start", {
          workspace: workspace.id,
          tool: "codex",
          mode: "direct",
          prompt: "Raise the retry limit on desktop",
          tools: { edit: "allow", bash: "ask", web: "ask" },
          change: "remote-scenes-third",
        })) as { session: number };
        third = editing.session;
        const followedSession = editing.session;
        const idle = (edits: number) =>
          waitFor(`edit ${edits} of the followed desktop session`, () => {
            const current = lemon.window.state.selected;
            return current?.host === DESKTOP &&
              current.session.id === followedSession &&
              current.session.process?.state === "idle" &&
              current.events.filter((event) => event.detail.kind === "edit").length >= edits
              ? current
              : undefined;
          });
        await waitFor("the followed desktop session in the list", () =>
          lemon.window.state.sessions.find(
            (item: SessionRow) => item.host === DESKTOP && item.session.id === followedSession,
          ),
        );
        lemon.window.select({ host: DESKTOP, session: followedSession });
        assert.ok(lemon.window.following((await idle(1)).session), "follow is on for the session");
        let edits = 1;
        let followed = "";
        failures.push(
          ...(await shootLooks(
            lemon,
            "remote-follow",
            async () => {
              const limit = 3 + edits;
              await lemon.window.receive({
                type: "send",
                host: DESKTOP,
                session: followedSession,
                text: `Raise the retry limit to ${limit}`,
              });
              edits += 1;
              const editor = await waitFor(`desktop's file with the limit ${limit}`, () =>
                vscode.window.visibleTextEditors.find(
                  ({ document }) =>
                    document.uri.scheme === "lemon-version" &&
                    document.uri.path === `/${RETRY}` &&
                    document.getText() === retryText(limit),
                ),
              );
              followed = editor.document.uri.toString();
              assert.equal(editor.viewColumn, vscode.ViewColumn.Two, "beside the session window");
              assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, 1, "the focus stays");
              await waitFor("the edited lines highlighted", () => editingNowOf(followed));
              await idle(edits);
              // The row of the edited lines is Follow's now, and says `Editing`: the other provider
              // is left with the one row above line 1 (Why?, Diff, Revert this edit, who and when).
              await waitFor("its row of lenses", () =>
                lensServed.byUri.get(followed)?.count === 4 ? true : undefined,
              );
            },
            () => assert.ok(editingNowOf(followed), "the highlight was gone before the shot"),
          )),
        );
        // The same tab showed every version.
        const tabs = vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .filter((tab) => tab.input instanceof vscode.TabInputText);
        assert.deepEqual(
          tabs.map((tab) => [String((tab.input as vscode.TabInputText).uri), tab.isPreview]),
          [[followed, true]],
        );
        await vscode.window.tabGroups.close(tabs);

        // 6. desktop's Project Map in a tab of its own (section 15.4): desktop's files and sessions.
        await noteOnDesktop(desktopRoot, repo);
        await vscode.commands.executeCommand("lemon.openMap", {
          host: DESKTOP,
          workspace: workspace.id,
        });
        const mapNow = () => lemon.map.lastMessage(workspace.id, DESKTOP);
        await until("desktop's Project Map", () => {
          const last = mapNow();
          const graph = last?.type === "state" ? (last.state as MapTabState).graph : null;
          return graph && !graph.indexing && graph.nodes.length > 2 ? true : undefined;
        }).catch((error: Error) => {
          throw new Error(
            `${error.message} The tab has ${JSON.stringify(mapNow())?.slice(0, 2000)}`,
          );
        });
        assert.equal(
          lemon.map.lastMessage(workspace.id),
          null,
          "no map of this computer has its ID",
        );
        failures.push(
          ...(await shootLooks(
            lemon,
            "remote-map",
            () => delay(400),
            () => {},
            "map",
          )),
        );
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

        // 6b. The same map as a page of the session window (alt+m), with the module of the session's
        // file in the side panel; its links are pressed in the page and lead to desktop's (15.4).
        const node = "m:src/checkout/";
        const onPage = async () => {
          lemon.window.select({ host: DESKTOP, session: followedSession });
          await waitFor("the followed desktop session selected", () =>
            lemon.window.state.selected?.session.id === followedSession ? true : undefined,
          );
          if (lemon.window.mapPage.view === null) await lemon.window.key("map");
          await waitFor("desktop's map in the session window", () => {
            const view = lemon.window.mapPage.view;
            return view?.host === DESKTOP && view.graph.nodes.some((n) => n.id === node)
              ? true
              : undefined;
          });
          if (lemon.window.mapPage.view?.node?.node.id !== node)
            await clickIn(lemon, "session", `.lm-embedded [data-node="${node}"]`);
          await waitFor("the side panel of the module", () =>
            lemon.window.mapPage.view?.node?.node.id === node ? true : undefined,
          );
        };
        failures.push(...(await shootLooks(lemon, "remote-map-page", onPage)));
        const panel = ".lm-embedded .lm-panel";
        const leadsTo = async (link: string, what: string, there: () => boolean) => {
          await onPage();
          await until(`${what}: the link`, () =>
            clickIn(lemon, "session", `${panel} ${link}`).then(
              () => true,
              () => undefined,
            ),
          );
          await waitFor(`${what} of desktop`, () => (there() ? true : undefined));
        };
        await leadsTo(".lm-p-row .lm-link.lm-mono", "the file", () =>
          vscode.window.visibleTextEditors.some(
            ({ document }) =>
              document.uri.scheme === "lemon-version" &&
              document.uri.path.startsWith("/src/checkout/") &&
              document.getText().length > 0,
          ),
        );
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        await leadsTo(".lm-p-sec:has(.lm-sec-h > .codicon-diff) .lm-sec-aside", "Changes", () => {
          const shown = activeChangesPanels()?.lastState();
          return shown?.host === DESKTOP && shown.files.some((file) => file.path === RETRY);
        });
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        await leadsTo(".lm-p-sec:has(.lm-sec-h > .codicon-target) .lm-sec-aside", "Impact", () => {
          const shown = activeImpactPanels()?.lastState();
          return shown?.host === DESKTOP && shown.impact.start.path !== undefined;
        });
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        // Why: the episode of the edit is one of the session, which the window shows again.
        await leadsTo(
          ".lm-p-sec:has(.lm-sec-h > .codicon-question) .lm-link",
          "the session of the edit",
          () => lemon.window.mapPage.view === null && lemon.window.state.selected?.host === DESKTOP,
        );

        // 7. desktop's Impact tab while desktop does not answer: what it loaded stays, and Confirm and
        // Change… of the assumption are off (section 15.4).
        await vscode.commands.executeCommand("lemon.showImpact", {
          host: DESKTOP,
          workspace: workspace.id,
          paths: [RETRY],
          level: "file",
        });
        await waitFor("the assumption in desktop's Impact tab", () =>
          activeImpactPanels()?.lastState()?.impact.decisions.length ? true : undefined,
        );
        const action = ".im-inline-actions .link";
        await freeze(desktop.pid, true);
        frozen = true;
        await hostState(lemon, "lost", 90_000);
        failures.push(
          ...(await shootLooks(
            lemon,
            "remote-impact-down",
            async () => {
              await hostState(lemon, "lost", 20_000);
              await clickIn(lemon, "impact", `${action}:disabled`);
            },
            () => {},
            "impact",
          )),
        );
        await freeze(desktop.pid, false);
        frozen = false;
        // The link comes back by itself: Confirm is on, and it confirms desktop's assumption there.
        await hostState(lemon, "connected", 60_000);
        await until("Confirm on again", () =>
          clickIn(lemon, "impact", `${action}:not(:disabled)`).then(
            () => true,
            () => undefined,
          ),
        );
        await until("the assumption confirmed on desktop", async () => {
          const { decisions } = (await desktop?.call("journal.decisions", {
            workspace: workspace.id,
          })) as { decisions: { key: string; status: string }[] };
          return decisions.some((d) => d.key === "retry-limit" && d.status === "confirmed")
            ? true
            : undefined;
        });
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

        // 8. The risks of a desktop session: on its row while another session is open (section
        // 16.3), then in its own RISK region, whose line leads to the event (section 6.4).
        await risksOnDesktop(desktopRoot, repo);
        const risky = await waitFor("the risks on the row of the desktop session", () =>
          lemon.window.state.sessions.find(
            ({ host, session }: SessionRow) =>
              host === DESKTOP && session.title === RISKY && session.risks?.length === 2,
          ),
        );
        lemon.window.open();
        await vscode.commands.executeCommand("notifications.clearAll");
        failures.push(
          ...(await shootLooks(lemon, "remote-risk-row", async () => {
            lemon.window.select({ host: DESKTOP, session: id });
            await waitFor("the other desktop session", () =>
              lemon.window.state.selected?.session.id === id ? true : undefined,
            );
          })),
          ...(await shootLooks(lemon, "remote-risk-link", async () => {
            lemon.window.select({ host: DESKTOP, session: risky.session.id });
            await waitFor("the risks of the desktop session", () =>
              lemon.window.state.selected?.risk.length === 2 ? true : undefined,
            );
            await lemon.window.painted();
            await clickIn(lemon, "session", ".session-risk-region .rk-link");
          })),
        );
      } finally {
        const left: string[] = [];
        const step = async (what: string, act: () => unknown) => {
          try {
            await act();
          } catch (error) {
            left.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
          }
        };
        if (desktop && frozen) await step("desktop thawed", () => freeze(desktop!.pid, false));
        await step("no desktop selection", () => {
          if (lemon.window.state.selected?.host === DESKTOP) lemon.window.select(null);
        });
        await step("no document of desktop left open", async () => {
          for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs))
            if (
              tab.input instanceof vscode.TabInputText &&
              tab.input.uri.scheme === "lemon-version"
            )
              await vscode.window.tabGroups.close(tab);
        });
        for (const session of [first, second, third]) {
          if (desktop && session !== null)
            await step(`desktop session ${session} stopped`, () =>
              desktop?.call("session.stop", { session, change: `remote-scenes-stop-${session}` }),
            );
        }
        await step("the laptop's pairing removed", () => pairRemove(run, root, DESKTOP));
        await step("desktop's pairing removed", () => pairRemove(run, desktopRoot, LAPTOP));
        await step("desktop gone from the window", () =>
          waitFor("desktop gone from the window", () =>
            desktopView(lemon) ||
            lemon.window.state.sessions.some((item: SessionRow) => item.host === DESKTOP)
              ? undefined
              : true,
          ),
        );
        await step("desktop's profile gone", () =>
          assert.equal(desktopProfile(root), null, "no desktop paired on the laptop"),
        );
        await step("desktop's host stopped", () => desktop?.stop());
        await step("the temporary folder removed", () =>
          rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 }),
        );
        if (left.length) console.error(`remote scenes cleanup: ${left.join("; ")}`);
      }
      assert.ok(
        failures.length === 0,
        `${failures.length} scene shots failed:\n  ${failures.join("\n  ")}`,
      );
    },
  ],
];
