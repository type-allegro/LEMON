// Start `lemonade-host serve` detached so that it outlives the window. Ported from desktop/host.cts.
import type { SpawnOptions } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { devNull } from "node:os";
import { startHidden } from "../background.ts";
import type { HostCommand } from "./client.ts";
import type { Platform } from "./paths.ts";

const START_TIMEOUT = 10_000;

export interface ServeDeps {
  platform?: Platform;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ServeChild;
}

/** A host that was started. */
export interface Served {
  /** False when it ended, as one does that finds the lock of another host. */
  runs(): boolean;
}

export interface ServeChild {
  once(event: "error" | "exit" | "close", listener: (...args: never[]) => void): unknown;
  unref?(): void;
  kill?(): unknown;
  stdout?: { on(event: "data", listener: (data: Buffer) => void): unknown } | null;
}

/**
 * Standard streams of the detached host. Chromium leaves many descriptors inheritable, and a host
 * that kept them would hold the window's pipes and files for as long as it lives. On Unix every
 * descriptor up to 1023 is replaced by /dev/null in the child.
 */
function quietStdio(): { stdio: SpawnOptions["stdio"]; done: () => void } {
  const nul = openSync(devNull, "r+");
  return { stdio: Array.from({ length: 1024 }, () => nul), done: () => closeSync(nul) };
}

function startUnix(spec: HostCommand, deps: ServeDeps): Served {
  const spawn = deps.spawn ?? startHidden;
  const quiet = quietStdio();
  try {
    const server = spawn(spec.command, spec.args, {
      detached: true,
      stdio: quiet.stdio,
      windowsHide: true,
      env: spec.env,
    });
    let runs = true;
    const ended = () => void (runs = false);
    server.once("error", ended);
    server.once("exit", ended);
    server.unref?.();
    return { runs: () => runs };
  } finally {
    quiet.done();
  }
}

function isThere(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Windows gives a child every inheritable handle of its parent, and Node's spawn asks for that: a
 * host started directly would keep the window's pipes and files for as long as it lives. The
 * host's own `start` (docs/extension.md section 2.3) starts `serve` with no handle of its caller,
 * detached and hidden, prints the process ID of `serve` and ends at once, so what it inherited
 * closes with it. `spec` names `serve`; the same program is asked to `start` instead.
 */
function startWindows(spec: HostCommand, deps: ServeDeps): Promise<Served> {
  const spawn = deps.spawn ?? startHidden;
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("LEMON's background program could not be started."));
    const at = spec.args.lastIndexOf("serve");
    if (at < 0) return failed();
    let output = "";
    const starter = spawn(
      spec.command,
      spec.args.map((arg, i) => (i === at ? "start" : arg)),
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, env: spec.env },
    );
    const timer = setTimeout(() => {
      starter.kill?.();
      failed();
    }, START_TIMEOUT);
    starter.stdout?.on("data", (data: Buffer) => {
      output += data.toString("utf8");
    });
    starter.once("error", (() => {
      clearTimeout(timer);
      failed();
    }) as never);
    starter.once("close", ((code: number | null) => {
      clearTimeout(timer);
      const pid = Number(output.trim());
      if (code !== 0 || !Number.isInteger(pid) || pid <= 0) return failed();
      resolve({ runs: () => isThere(pid) });
    }) as never);
  });
}

/** Start `serve` for `spec` (a HostCommand built with the arguments `serve --root <root>`). */
export async function startServe(spec: HostCommand, deps: ServeDeps = {}): Promise<Served> {
  const platform = deps.platform ?? process.platform;
  return platform === "win32" ? startWindows(spec, deps) : startUnix(spec, deps);
}
