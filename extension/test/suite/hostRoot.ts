// Fresh host roots for the scenes (docs/extension.md section 27.1, Scenes). The run's host
// (tests/ext/vscode.mjs) serves LEMON_TEST_ROOT for the whole VS Code run and keeps what every test
// before recorded: sessions, requests and their ids, rules, episodes. A test or scene that saves
// frames starts from a root of its own instead: `freshRoot` starts a `lemon-host serve` with the
// run's stand-in agents on an empty folder beside the run's root, then points `lemon.root` at it,
// which makes LEMON close its connections, connect to that host and read its folders anew
// (src/service.ts). The host serves before LEMON looks, so LEMON never starts one of its own; the
// fresh host before it is stopped once LEMON has left it. `backToRunRoot` (./index.ts, after each
// suite file) points LEMON at the run's root again and stops the last fresh host, so no host
// outlives the run. `resetWorkspace` puts the files of the test workspace back to the fixture's
// commit, for a scene that shows the files of the project. Synthetic data only.
import * as assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { HostClient } from "../../src/client";
import { lensServed } from "../../src/editor";
import type { LemonApi } from "../../src/extension";
import { COMMIT_SETTLE_MS, HEAD_STAT_MS } from "../../src/recorder";

const exec = promisify(execFile);

/** The root the run's host serves (tests/ext/vscode.mjs). */
export const runRoot = process.env.LEMON_TEST_ROOT ?? "";
const hostBinary = process.env.LEMON_TEST_HOST_BIN ?? "";
const standIn = process.env.LEMON_TEST_STANDIN ?? "";
const workspace = process.env.LEMON_TEST_WORKSPACE ?? "";
/** The commit of the workspace fixture (tests/ext/vscode.mjs). */
const workspaceBase = process.env.LEMON_TEST_WORKSPACE_BASE ?? "";

/**
 * The root LEMON uses now: the run's, or the fresh root of the scene. Modules that record into the
 * journal read it at each call (an ES module binding: ./scenes.ts passes it on as `root`), and
 * LEMON_TEST_ROOT follows it for the helpers that read the environment.
 */
export let root = runRoot;

interface FreshHost {
  root: string;
  child: ChildProcess;
  client: HostClient;
}

let fresh: FreshHost | null = null;
/**
 * The fresh host LEMON left last, on its way out. A host takes some 2.5 s to end, which nothing on
 * screen waits for: the next `freshRoot` and `backToRunRoot` do, so no more than one is ending.
 */
let leaving: Promise<void> = Promise.resolve();
let made = 0;

async function until<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 20_000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await delay(50);
  }
}

/**
 * <dir>/bin as LEMON installs it, from the run root's copy: a link where the file system allows it.
 * LEMON then finds its program in place and copies nothing (src/install.ts).
 */
function installedCopy(dir: string): void {
  const from = join(runRoot, "bin");
  if (!existsSync(join(from, "version"))) return;
  const to = join(dir, "bin");
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of ["lemon-host", "lemon-host.exe", "lemon", "lemon.exe", "version"]) {
    const source = join(from, name);
    if (!existsSync(source)) continue;
    try {
      linkSync(source, join(to, name));
    } catch {
      copyFileSync(source, join(to, name));
    }
  }
}

/** `lemon-host serve` on `dir` with the run's stand-in agents, once it answers `hello`. */
async function serve(dir: string): Promise<FreshHost> {
  const child = spawn(hostBinary, ["serve", "--root", dir], {
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      LEMON_EXTERNAL_PROVIDERS: "off",
      ...(standIn ? { LEMON_AGENT_BIN_DIR: join(standIn, "bin") } : {}),
    },
  });
  const client = new HostClient({ binary: hostBinary, root: dir });
  try {
    await until(
      `the fresh host on ${dir}`,
      async () => {
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error(
            `lemon-host serve on ${dir} ended (${child.exitCode ?? child.signalCode})`,
          );
        try {
          await client.call("hello", {}, 2000);
          return true;
        } catch {
          return undefined;
        }
      },
      15_000,
    );
  } catch (error) {
    child.kill();
    await client.close();
    throw error;
  }
  return { root: dir, child, client };
}

async function stop(host: FreshHost): Promise<void> {
  const { child, client } = host;
  if (child.exitCode === null && child.signalCode === null) {
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const timer = setTimeout(() => child.kill(), 3000);
    await client.call("shutdown", {}, 3000).catch(() => child.kill());
    await ended;
    clearTimeout(timer);
  }
  await client.close();
}

/** Points `lemon.root` at `dir` and waits until LEMON is connected there with every folder open. */
async function useRoot(lemon: LemonApi, dir: string): Promise<void> {
  root = dir;
  process.env.LEMON_TEST_ROOT = dir;
  await vscode.workspace
    .getConfiguration("lemon")
    .update("root", dir, vscode.ConfigurationTarget.Global);
  await until(`LEMON connected to ${dir}`, () =>
    lemon.service.root === dir &&
    lemon.service.status === "connected" &&
    lemon.service.stateList().every((state) => state.workspace)
      ? true
      : undefined,
  );
  await lemon.window.refresh();
}

/**
 * Gives what follows a host root of its own, empty, served with the run's stand-in agents, and
 * LEMON connected to it. `label` names the folder (<run folder>/roots/<n>-<label>).
 */
export async function freshRoot(lemon: LemonApi, label: string): Promise<string> {
  assert.ok(runRoot && hostBinary, "a fresh root needs the real-host run of tests/ext/vscode.mjs");
  const dir = join(dirname(runRoot), "roots", `${String(++made).padStart(3, "0")}-${label}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // `lemon-host serve` refuses a root that others can enter.
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  installedCopy(dir);
  const host = await serve(dir);
  const before = fresh;
  fresh = host;
  await useRoot(lemon, dir);
  await leaving;
  if (before) {
    leaving = stop(before);
    // A failure is of the one who waits for it, not an unhandled rejection until then.
    leaving.catch(() => undefined);
  }
  console.log(`       fresh host root ${dir}`);
  return dir;
}

/**
 * Ends the fresh host in the middle of `method`, as a crash or a power cut does, and serves its root
 * again. The host is killed once `reached` says so, and `meanwhile` does what happens before the next
 * host starts. LEMON is on the run's root until then: it would start a host of its own at once.
 */
export async function crashDuring(
  lemon: LemonApi,
  [method, params]: [method: string, params: Record<string, unknown>],
  reached: () => boolean,
  meanwhile: () => void,
): Promise<void> {
  assert.ok(fresh, "a fresh host to end");
  const { root: dir, child, client } = fresh;
  await useRoot(lemon, runRoot);
  const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let answer: "none" | "result" | "error" = "none";
  const asked = client.call(method, params, 30_000).then(
    () => (answer = "result"),
    () => (answer = "error"),
  );
  for (const end = Date.now() + 20_000; !reached();) {
    assert.equal(answer, "none", `${method} answered before the host could be ended`);
    assert.ok(Date.now() < end, `${method} did not come as far as it should`);
    await new Promise((resolve) => setImmediate(resolve));
  }
  child.kill("SIGKILL");
  meanwhile();
  await ended;
  await client.close();
  assert.notEqual(await asked, "result", `${method} ended before the host did`);
  fresh = await serve(dir);
  await useRoot(lemon, dir);
}

/** LEMON on the run's root again, and the last fresh host stopped. Nothing when it never left. */
export async function backToRunRoot(lemon: LemonApi): Promise<void> {
  if (root !== runRoot) await useRoot(lemon, runRoot);
  const last = fresh;
  fresh = null;
  if (last) await stop(last);
  await leaving;
}

/** git in the test workspace, the synthetic repository of the run, with no configuration but its own. */
const git = (...args: string[]) =>
  exec("git", ["-c", "user.name=Mina", "-c", "user.email=mina@example.invalid", ...args], {
    cwd: workspace,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });

/**
 * Closes the files of the project, not the LEMON tabs: a file open while the ones it imports leave
 * is an error of TypeScript, which VS Code counts on after the file was closed (`⊗ 2`).
 */
async function closeFiles(): Promise<void> {
  await vscode.window.tabGroups.close(
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        ({ input }) =>
          input instanceof vscode.TabInputText || input instanceof vscode.TabInputTextDiff,
      ),
  );
}

/** TypeScript reads the project anew: it goes on looking for the files that left (`⊗ 2`). */
export async function readProjectAnew(): Promise<void> {
  if (vscode.extensions.getExtension("vscode.typescript-language-features")?.isActive)
    await vscode.commands.executeCommand("typescript.restartTsServer");
}

/**
 * Has LEMON ask who wrote `doc` again. VS Code holds a file up to 3 minutes after its editor closed:
 * one that comes back with the text of the look before keeps the attribution that look's host gave
 * (`1 min ago` in a session of 7 s). A file whose language changes is closed and opened for the
 * extensions, with nothing of it changed. Returns the `lensServed.seq` after which every serve is of
 * the new answer.
 */
export async function askAgain(doc: vscode.TextDocument): Promise<number> {
  const language = doc.languageId;
  await vscode.languages.setTextDocumentLanguage(doc, "plaintext");
  const asked = lensServed.seq;
  await vscode.languages.setTextDocumentLanguage(doc, language);
  return asked;
}

const head = async () => (await git("rev-parse", "HEAD")).stdout.trim();

/**
 * Runs `change` and, when it moved HEAD, waits until LEMON has recorded the commit there. LEMON does
 * so once HEAD stayed the same for a while: on a fresh root taken before that, the commit came as a
 * session of the scene and moved the numbers of the others (the map of the first theme had #3).
 */
async function movingHead(change: () => Promise<unknown>): Promise<void> {
  const before = await head();
  await change();
  if ((await head()) !== before) await delay(COMMIT_SETTLE_MS + 2 * HEAD_STAT_MS);
}

/**
 * Commits the files of the test workspace as they are. A scene that brings a project of its own
 * then shows in git (the badge of Source Control, `main*`) only what its sessions change, as in a
 * person's repository. `resetWorkspace` leaves the commit behind.
 */
export async function commitWorkspace(message: string): Promise<void> {
  await git("add", "--all");
  await movingHead(() => git("commit", "--quiet", "--message", message));
}

/** The files of the test workspace as last committed, without the ones a session added since. */
export async function restoreCommitted(): Promise<void> {
  await closeFiles();
  await git("checkout", "--quiet", "--force", "HEAD", "--", ".");
  await git("clean", "--quiet", "-d", "--force");
  await readProjectAnew();
}

/**
 * The files of the test workspace as the fixture committed them: every tracked file back, every
 * file a test added removed (git's ignored files too), on the fixture's branch. The repository is
 * the synthetic one of tests/ext/vscode.mjs in the run's temporary folder, never this checkout.
 * Before `freshRoot`, so that what LEMON makes of it stays on the root the scene leaves.
 */
export async function resetWorkspace(): Promise<void> {
  assert.ok(workspace && workspaceBase, "the workspace fixture names its commit");
  await closeFiles();
  await movingHead(() => git("checkout", "--quiet", "--force", "-B", "main", workspaceBase));
  // The installed packages stay, as in a person's folder (tests/ext/real/workspace.mjs).
  await git("clean", "--quiet", "-d", "--force", "-x", "--exclude=/node_modules/");
  await readProjectAnew();
}
