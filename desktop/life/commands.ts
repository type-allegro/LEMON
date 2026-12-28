// What the program does without a window (docs/desktop.md section 18.4). Nothing here needs the
// screen, the host or a window that is open, and Chromium is not started for it.
import { app } from "electron";
import { existsSync } from "node:fs";
import type { Connect } from "../connect/index.ts";
import type { DataFolder } from "./folder.ts";
import { inTurn } from "./turn.ts";

/** How long an open window may take to close. */
const QUIT_MS = 10_000;
const LOOK_AGAIN_MS = 200;

const print = (line: string) =>
  new Promise<void>((done) => void process.stdout.write(`${line}\n`, () => done()));

/** Takes LEMON's entries out of every settings file. One line for each file that still has them. */
async function disconnect({ root, problem }: DataFolder, make: () => Connect): Promise<number> {
  if (problem !== null || !root) {
    await print(problem ?? "LEMON's data folder is not known.");
    return 1;
  }
  try {
    const failed = await make().disconnectAll();
    for (const { path, reason } of failed) await print(`${path}: ${reason}`);
    return failed.length === 0 ? 0 : 1;
  } catch (error) {
    await print(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Asks an open window to close, and waits until it is gone. */
async function quit(root: string): Promise<number> {
  // Without this folder no window was ever there, and asking would make it.
  if (!existsSync(app.getPath("userData"))) return 0;
  const end = Date.now() + QUIT_MS;
  // Only the first time closes a window: a conversation that calls meanwhile opens the next one.
  for (let again = false; ; again = true) {
    const isGone = inTurn(root, () => {
      if (!app.requestSingleInstanceLock({ quit: true, again })) return false;
      app.releaseSingleInstanceLock();
      return true;
    });
    if (isGone) return 0;
    if (Date.now() > end) return 1;
    await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
  }
}

/** Resolves the exit code. */
export async function withoutWindow(
  what: "version" | "disconnect" | "quit",
  folder: DataFolder,
  connect: () => Connect,
): Promise<number> {
  if (what === "disconnect") return disconnect(folder, connect);
  if (what === "quit") return folder.root ? quit(folder.root) : 0;
  await print(app.getVersion());
  return 0;
}
