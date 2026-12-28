// Watches for console windows while a scenario runs (docs/desktop.md section 1): a program that LEMON
// starts in the background shows none, not even for a moment.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("consoles.ps1", import.meta.url));

/**
 * Starts the watcher. `stop` ends it and resolves with the console windows that are new since then:
 * `{ kind, title, pid, visible, above }`, where `above` begins with the program the window belongs to
 * and goes on with those that started it.
 */
export async function watchConsoles(t) {
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT];
  const child = spawn("powershell.exe", args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const ended = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const first = await lines.next();
  if (first.value !== "ready") throw new Error("The watcher of the console windows did not start");
  return {
    async stop() {
      child.stdin.end();
      const seen = [];
      for (let line = await lines.next(); !line.done; line = await lines.next())
        seen.push(JSON.parse(line.value));
      await ended;
      return seen;
    },
  };
}

/** Those of `windows` whose program one of the processes `pids` started, by whatever way. */
export const startedBelow = (windows, pids) =>
  windows.filter(({ above }) => above.some(({ pid }) => pids.includes(pid)));
