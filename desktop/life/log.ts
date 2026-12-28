// `<root>/logs/window.log`: what the window's program says of a failure (docs/desktop.md section 16.4).
//
// A line is one write at the end of the file, which is opened for it, so a second start that writes
// beside this one breaks no line, and an emptied folder (section 14.4) needs nothing else. No import
// from Electron, so a test runs it as it is.
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

/** A file above this size becomes the old one. */
export const LIMIT = 1024 * 1024;
export const NAME = "window.log";
export const OLD = "window.old.log";
/** For how long a sentence that comes again is only counted. */
const AGAIN_MS = 60_000;
/** The longest sentence, in characters. */
const LONGEST = 1_000;
/** How many sentences are remembered at a time. */
const MOST = 200;

export interface LogOptions {
  /** The data folder. */
  root: string;
  limit?: number;
  now?: () => number;
}

/** A sentence that was written, and how often it came again since. */
interface Said {
  at: number;
  again: number;
}

/** What is wrong with a text that is no JSON, without the piece of it that the engine quotes. */
const withoutJson = (text: string) =>
  text.replace(/(Unexpected token |\.{0,3}").* is not valid JSON/s, "The text is not valid JSON");

/** The first line of a text. A command that failed has what it printed behind it. */
function sentence(text: string): string {
  const [line = ""] = withoutJson(text.trim()).split(/[\r\n]/, 1);
  const plain = [...line.replace(/\p{Cc}/gu, " ")];
  return plain.length > LONGEST ? `${plain.slice(0, LONGEST).join("")}…` : plain.join("");
}

const counted = (text: string, again: number) =>
  `${text} (${again} more ${again === 1 ? "time" : "times"})`;

export class Log {
  private readonly root: string;
  private readonly folder: string;
  private readonly limit: number;
  private readonly now: () => number;
  private readonly said = new Map<string, Said>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a full disk or a killed program can have left a half of the last line. */
  private unsure = true;

  constructor({ root, limit = LIMIT, now = Date.now }: LogOptions) {
    this.root = root;
    this.folder = join(root, "logs");
    this.limit = limit;
    this.now = now;
  }

  /** Writes a sentence with the time, or counts it when it was said less than a minute ago. */
  say(text: string): void {
    const line = sentence(text);
    if (!line) return;
    this.settle();
    const said = this.said.get(line);
    if (said) {
      said.again += 1;
      this.later();
      return;
    }
    if (this.said.size >= MOST) this.end();
    this.write(line);
    this.said.set(line, { at: this.now(), again: 0 });
  }

  /** Writes how often each sentence came again, before the program ends. */
  end(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const [text, { again }] of this.said) if (again > 0) this.write(counted(text, again));
    this.said.clear();
  }

  /** The same for those whose minute is over. */
  private settle(): void {
    const now = this.now();
    for (const [text, { at, again }] of [...this.said]) {
      // A clock that was set back begins the minute anew.
      if (now >= at && now - at < AGAIN_MS) continue;
      this.said.delete(text);
      if (again === 0) continue;
      this.write(counted(text, again));
      // One that goes on has a line for each minute.
      this.said.set(text, { at: now, again: 0 });
    }
  }

  /** A count is written also when nothing is said any more. */
  private later(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.settle();
      if ([...this.said.values()].some(({ again }) => again > 0)) this.later();
    }, AGAIN_MS);
    this.timer.unref();
  }

  private write(text: string): void {
    const time = new Date(this.now()).toISOString().replace(/\.\d+Z$/, "Z");
    try {
      this.append(`${time} ${text}\n`);
    } catch {
      // Everything goes on without it.
    }
  }

  private append(line: string): void {
    // A folder that was removed while the program still runs does not come back for this.
    if (!existsSync(this.root)) return;
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const path = join(this.folder, NAME);
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
    if (size > 0 && size + Buffer.byteLength(line) > this.limit) this.putAway(path);
    const file = openSync(path, "a+", 0o600);
    try {
      const text = Buffer.from(this.unsure && endsHalf(file) ? `\n${line}` : line);
      this.unsure = true;
      this.unsure = writeSync(file, text) < text.length;
    } finally {
      closeSync(file);
    }
  }

  private putAway(path: string): void {
    try {
      renameSync(path, join(this.folder, OLD));
    } catch {
      // A file that keeps its name becomes larger, and no line is lost for it.
    }
  }
}

/** Whether the last line is a half one, and not one that another program writes at this moment. */
function endsHalf(file: number): boolean {
  const last = Buffer.alloc(1);
  for (let before = -1; ;) {
    const { size } = fstatSync(file);
    if (size === 0 || (readSync(file, last, 0, 1, size - 1) === 1 && last[0] === 0x0a))
      return false;
    if (size === before) return true;
    before = size;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}

// ---- a crash ----------------------------------------------------------------------------------

/** Errors the engine and the system make themselves: their text says nothing a person wrote. */
function isOwnText(error: Error): boolean {
  const { code, name } = error as NodeJS.ErrnoException;
  const ofEngine = [TypeError, RangeError, ReferenceError, SyntaxError].some(
    (type) => error instanceof type,
  );
  return ofEngine || (name === "Error" && typeof code === "string");
}

/** The first place in the program's own files that a stack names. */
function placeIn(stack: string): string | null {
  const frames = stack.split("\n").filter((line) => /^\s+at /.test(line));
  const own = frames.find((line) => !/node:|\(<anonymous>\)/.test(line)) ?? frames[0];
  return own?.trim().replace(/^at /, "") ?? null;
}

/**
 * What a crash is, with its place in the code. An error of the host or of this program can name a
 * task or a request, so only its kind is said.
 */
export function crashOf(error: unknown): string {
  if (!(error instanceof Error)) return "something that is no error";
  const what = isOwnText(error) ? sentence(`${error.name}: ${error.message}`) : error.name;
  const place = placeIn(error.stack ?? "");
  return place === null ? what : `${what}, at ${place}`;
}

/** Tells the crashes of this program, and changes nothing of what they lead to. */
export function tellCrashes(program: NodeJS.Process, say: (line: string) => void): void {
  program.on("uncaughtExceptionMonitor", (error, origin) => {
    if (origin === "uncaughtException") say(`The window's program crashed: ${crashOf(error)}`);
  });
  program.on("unhandledRejection", (error) =>
    say(`Something in the window's program failed: ${crashOf(error)}`),
  );
}
