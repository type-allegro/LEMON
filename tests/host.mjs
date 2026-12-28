import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

export const binary =
  process.env.LEMON_TEST_HOST ||
  resolve("target", "debug", process.platform === "win32" ? "lemonade-host.exe" : "lemonade-host");
export function scratch(label = "host") {
  const dir = process.env.LEMON_TEST_TEMP || tmpdir();
  mkdirSync(dir, { recursive: true });
  return mkdtempSync(join(dir, "lemon-" + label + "-"));
}

export function identity(root) {
  return execFileSync(binary, ["identity", "--root", root], { encoding: "utf8" }).trim();
}
export function profile(path, link) {
  writeFileSync(path, JSON.stringify(link), { mode: 0o600 });
  return path;
}

function launch(command, root, link, env, more = []) {
  const args = [command, "--root", root, ...(link ? ["--link", link] : []), ...more];
  const child = spawn(binary, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    // No test may call a model: external providers are off unless a test turns them on by name.
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off", ...env },
  });
  child.diagnostics = "";
  child.stderr.on("data", (data) => {
    child.diagnostics = (child.diagnostics + data).slice(-512);
  });
  child.stdin.on("error", () => {});
  return child;
}

export class Client {
  constructor(root, link) {
    this.child = launch("client", root, link);
    this.pending = new Map();
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => {
      const message = JSON.parse(line);
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      clearTimeout(call.timer);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    });
    const disconnected = () => {
      for (const call of this.pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error(this.child.diagnostics.trim() || "Host disconnected"));
      }
      this.pending.clear();
      this.closed = true;
    };
    this.child.once("close", disconnected);
    this.child.once("error", disconnected);
  }
  rpc(method, params = {}, id = randomUUID(), protocol = 1) {
    if (this.closed) return Promise.reject(new Error("Host disconnected"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("RPC timeout " + method));
      }, 35000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, protocol, method, params }) + "\n",
      );
    });
  }
  async close() {
    if (this.closed) return;
    const done = once(this.child, "close");
    const fallback = setTimeout(() => this.child.kill(), 1500);
    this.child.stdin.end();
    await done;
    clearTimeout(fallback);
  }
}

/** env adds to the environment of the host process only (LEMON_STAND_IN_HOLD_MS, for example), and
 * more to its arguments. */
export async function serve(root, link, env, more) {
  const process = launch("serve", root, link, env, more);
  try {
    for (let i = 0; i < 80; i++) {
      if (process.exitCode !== null) throw new Error(process.diagnostics);
      const client = new Client(root);
      try {
        const hello = await client.rpc("hello");
        return {
          client,
          process,
          hello,
          async stop() {
            if (process.exitCode === null && !process.signalCode) {
              const done = once(process, "exit");
              const timer = setTimeout(() => process.kill(), 3000);
              try {
                await client.rpc("shutdown");
              } catch {
                process.kill();
              }
              await done;
              clearTimeout(timer);
            }
            await client.close();
          },
        };
      } catch (error) {
        await client.close();
        if (i === 79) throw error;
        await delay(50);
      }
    }
  } catch (error) {
    process.kill();
    throw error;
  }
}
