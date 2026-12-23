// Step 8 without a second computer: another LEMON host on this one, with its own data folder and its
// own checkout, paired over 127.0.0.1 the way `LEMON: Pair desktop` and `LEMON: Accept a laptop`
// pair two computers. The rehearsal's frames of step 8 come from it, and the log says so; the final
// frames are of the person's own desktop (docs/extension.md section 15), from B06 or live.
import { spawn, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { createServer } from "node:net";
import { mkdirSync } from "node:fs";
import { Host } from "./host.mjs";
import { until } from "./vscode.mjs";

const LOOPBACK = "127.0.0.1";

/**
 * A port for the link that nobody uses, below the ones the system hands out by itself: one of those
 * can go to another program before the link listens on it.
 */
async function freePort() {
  const free = (port) =>
    new Promise((resolve) => {
      const server = createServer();
      server.once("error", () => resolve(false));
      server.listen(port, LOOPBACK, () => server.close(() => resolve(true)));
    });
  for (;;) {
    const port = 20_000 + randomInt(10_000);
    if (await free(port)) return port;
  }
}

function git(env, ...args) {
  const run = spawnSync("git", args, { env, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args[0]}: ${run.stderr}`);
}

function pair(binary, env, ...args) {
  const run = spawnSync(binary, ["pair", ...args, "--json"], { env, encoding: "utf8" });
  const line = run.stdout.trim().split("\n").at(-1);
  const answer = line ? JSON.parse(line) : null;
  if (run.status !== 0 || !answer || answer.error)
    throw new Error(`lemon-host pair ${args[0]}: ${answer?.error ?? run.stderr}`);
  return answer;
}

/** The second host of this computer, for step 8: `start()` pairs it and starts one agent there. */
export function desktopOf({ binary, root: laptopRoot, repository, at, env, real, task }) {
  const { prompts, names } = task;
  const root = at("desktop", "root");
  const folder = at("desktop", "ws", names.folder);
  let child = null;
  let host = null;
  return {
    kind: "loopback",
    what: "a second LEMON host of this computer, paired over 127.0.0.1, in place of desktop",
    async start() {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      // The same repository, as far as the person has it on this computer.
      git(env, "clone", "--quiet", "--no-hardlinks", repository, folder);
      git(env, "-C", folder, "remote", "remove", "origin");
      const port = String(await freePort());
      const code = pair(
        binary,
        env,
        "code",
        "--root",
        laptopRoot,
        "--address",
        LOOPBACK,
        "--port",
        port,
      );
      const accepted = pair(
        binary,
        env,
        ...["add", "--root", root, "--name", "laptop", "--expect", "client", "--code", code.code],
      );
      pair(
        binary,
        env,
        ...["add", "--root", laptopRoot, "--name", "desktop", "--expect", "host"],
        ...["--code", accepted.code, "--replace"],
      );
      child = spawn(binary, ["serve", "--root", root], { env, stdio: "ignore" });
      host = new Host(binary, root, env);
      await until("the second host", () => host.call("hello").catch(() => null));
      const workspace = await host.call("journal.open", { root: folder });
      const { session } = await host.call("session.start", {
        workspace: workspace.id,
        tool: "claude-code",
        mode: "direct",
        prompt: prompts.desktop.prompt,
        ...(real ? { model: prompts.models.desktop } : {}),
        tools: { edit: "ask", bash: "ask", web: "ask" },
        change: "demo-desktop-start",
      });
      const events = async () =>
        (await host.call("journal.session", { workspace: workspace.id, id: session, limit: 500 }))
          .events;
      return {
        approved: async () =>
          (await host.call("approval.list", { state: "approved" })).approvals.some(
            (a) => a.session === session,
          ),
        heard: async (text) =>
          (await events()).some((e) => e.kind === "prompt" && e.detail.text === text),
        /** Its turn is over: it neither works nor waits for the person. */
        rests: async () =>
          ["idle", "ended"].includes(
            (await host.call("journal.session", { workspace: workspace.id, id: session, limit: 1 }))
              .session.state,
          ),
        /** The link breaks while the other computer goes on: its host neither answers nor ends. */
        freeze: (on) => process.kill(child.pid, on ? "SIGSTOP" : "SIGCONT"),
      };
    },
    stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      process.kill(child.pid, "SIGCONT");
      host.stop();
    },
  };
}
