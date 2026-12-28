// Helpers for what only a real Windows shows (docs/desktop.md chapter 3 and sections 4.4 to 4.6).
// Synthetic data only; every process started here ends by itself or is ended by its process ID.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Client, binary, waitFor } from "../app/support.mjs";

export * from "../app/support.mjs";

export const WINDOWS = process.platform === "win32";
/** Why a file of this folder has nothing to run elsewhere. */
export const ONLY_WINDOWS = !WINDOWS && "it is about what only Windows has";

/** The environment of a program under test: no provider, and `root` as its data folder. */
export const environment = (root, env) => ({
  ...process.env,
  LEMON_EXTERNAL_PROVIDERS: "off",
  ...(root && { LEMONADE_ROOT: root }),
  ...env,
});

/**
 * Runs a program that has no console, as one has whose parent is an app with windows; without
 * `detached` it has a hidden one. Resolves with its process ID, its exit code and what it printed.
 */
export async function runAlone(
  command,
  args,
  { root, env, cwd, input = "", detached = true } = {},
) {
  const child = spawn(command, args, {
    // DETACHED_PROCESS: without it the program would share the console of this test.
    detached,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    cwd,
    env: environment(root, env),
  });
  let stdout = "";
  let stderr = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8");
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const [code] = await once(child, "close");
  return { pid: child.pid, code, stdout, stderr };
}

/**
 * Starts the host as the window does: `start` prints its process ID, and it has no console. Resolves
 * when it answers.
 */
export async function startHostAlone(root, { program = binary, env } = {}) {
  const started = await runAlone(program, ["start", "--root", root, "--window", "on"], { env });
  if (started.code !== 0) throw new Error(`The host did not start: ${started.stderr}`);
  const hello = async () => {
    const client = new Client(root);
    const answer = await client.rpc("hello").catch(() => null);
    await client.close();
    return answer;
  };
  await waitFor(hello, { label: "the host" });
  return Number(started.stdout.trim());
}
