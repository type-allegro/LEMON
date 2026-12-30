// The program that holds the connection to one paired computer: `lemonade-host client --root <root>
// --link <root>/hosts/<ref>.json` (docs/remote.md section 4). It takes one request a line and gives one
// answer a line. No import from Electron, and the clock and the start are given.
import { join } from "node:path";
import { startHidden } from "../background.ts";
import { hostCommand, type ChildLike, type SpawnFn } from "../host/client.ts";
import type { Clock } from "../update/updates.ts";

/** For how long a client whose input is closed may take to end. */
export const END_MS = 1_500;
const NEWLINE = 10;

export interface ClientOptions {
  /** The program of the host. */
  binary: string;
  root: string;
  ref: string;
  spawn?: SpawnFn;
  clock: Clock;
  onLine: (text: string) => void;
  /** Once, when it ended. Null: from outside, or it could not be started. */
  onExit: (code: number | null) => void;
}

export interface Client {
  write(line: string): void;
  /** Closes its input, and ends it when that is not enough. */
  end(): void;
  kill(): void;
  /** Resolves when it ended. */
  readonly gone: Promise<void>;
}

const startClientProgram: SpawnFn = (command, args, env) =>
  // Nobody reads what it says of a failure: it can name an address, and the exit code says enough.
  startHidden(command, args, { stdio: ["pipe", "pipe", "ignore"], env });

/**
 * Tells each line of `output`. Only a line feed ends one: a text of a conversation can hold the other
 * marks for which `node:readline` breaks a line.
 */
function readLines(output: NonNullable<ChildLike["stdout"]>, onLine: (text: string) => void): void {
  let parts: Buffer[] = [];
  output.on("data", (bytes: Buffer) => {
    let from = 0;
    for (let at = bytes.indexOf(NEWLINE); at >= 0; at = bytes.indexOf(NEWLINE, from)) {
      const line = Buffer.concat([...parts, bytes.subarray(from, at)]);
      parts = [];
      from = at + 1;
      onLine(line.toString("utf8"));
    }
    if (from < bytes.length) parts.push(bytes.subarray(from));
  });
}

export function startClient(options: ClientOptions): Client {
  const { binary, root, ref, spawn = startClientProgram, clock, onLine, onExit } = options;
  const link = join(root, "hosts", `${ref}.json`);
  const { command, args, env } = hostCommand(binary, ["client", "--root", root, "--link", link]);
  let child: ChildLike | null = null;
  let callOff: () => void = () => undefined;
  let hasEnded = false;
  let end: () => void = () => undefined;
  const gone = new Promise<void>((resolve) => (end = resolve));
  const over = (code: number | null) => {
    if (hasEnded) return;
    hasEnded = true;
    callOff();
    end();
    onExit(code);
  };
  try {
    child = spawn(command, args, env);
    // One that is gone does not read any more, and its end is told by itself.
    child.stdin?.on("error", () => undefined);
    if (child.stdout) readLines(child.stdout, onLine);
    child.once("error", () => over(null));
    child.once("close", over);
  } catch {
    // Told later, as the end of one that was started: who starts it does not know it yet.
    queueMicrotask(() => over(null));
  }
  const kill = () => void child?.kill("SIGKILL");
  return {
    write: (line) => void child?.stdin?.write(`${line}\n`),
    end() {
      child?.stdin?.end();
      if (!hasEnded) callOff = clock.later(END_MS, kill);
    },
    kill,
    gone,
  };
}
