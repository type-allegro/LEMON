// Ending the process of an older host that was asked to end and stays (docs/inside.md section 10,
// `Repairs (37)`). A host names no process, so the system is asked for it: a program of LEMON's that
// serves this data folder as a window starts one (link.ts). A number alone is not enough: Windows gives
// the number of a process that ended to the next one within seconds. So when it began counts too, and
// is looked at again at the moment it is ended.
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Coded } from "../../shared/journal.ts";
import { outputOf } from "../background.ts";
import { coded } from "../update/words.ts";
import { hostFileName, type Platform } from "./paths.ts";

export interface HostProcess {
  pid: number;
  /** As the system says it: a count that only the system knows the start of. */
  began: string;
}

/**
 * `gone`: it ended by itself. `other`: another program has its number. `stays`: the system did not end
 * it.
 */
export type Ending = "ended" | "gone" | "other" | "stays";

export interface Processes {
  /** The host that serves `root`, null when none is found. */
  find(root: string): Promise<HostProcess | null>;
  end(host: HostProcess): Promise<Ending>;
}

/** A number of a process is a name: as a count it would be written `4,120`. */
const byNumber = (pid: number): Coded["args"] => ({ process: String(pid) });

export const GONE = coded(
  "versions.end.gone",
  "The older LEMON had ended already, so nothing was ended.",
);
export const notOurs = (process: number): Coded =>
  coded(
    "versions.end.other",
    `Process ${process} is another program by now, so it was not ended. The older LEMON is gone.`,
    byNumber(process),
  );
export const notEnded = (process: number): Coded =>
  coded(
    "versions.end.stays",
    `The system did not end process ${process}. End it in the system’s list of processes.`,
    byNumber(process),
  );
export const notFound = (process: string): Coded =>
  coded(
    "versions.end.unknown",
    `LEMON did not find the process of the older one. End it in the system’s list of processes: ${process}.`,
    { process },
  );
/** All of them, for the test that compares them with the texts of the app. */
export const SENTENCES: readonly Coded[] = [
  ...[GONE, notOurs(4120), notEnded(4120)],
  notFound("lemonade-host.exe"),
];

/** A process of the program that is looked for, with what stands behind its name. */
interface Seen extends HostProcess {
  args: string;
}

/** What each system is asked. */
interface System {
  /** The processes of this person that run the program `name`. */
  all(name: string): Promise<Seen[]>;
  end(host: HostProcess): Promise<Ending>;
}

const LOOK_MS = 15_000;
const GONE_MS = 5_000;

const linesOf = (output: string) => output.split(/\r?\n/).filter((line) => line.trim() !== "");

// ---- Linux and macOS ------------------------------------------------------------------------

type Kill = (pid: number, signal: NodeJS.Signals) => void;
const errorOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** `beganOf`: when the process with this number began, null when there is none. */
async function endByNumber(
  { pid, began }: HostProcess,
  beganOf: (pid: number) => Promise<string | null>,
  kill: Kill,
): Promise<Ending> {
  const now = await beganOf(pid);
  if (now === null) return "gone";
  if (now !== began) return "other";
  try {
    // It was asked to end before, and one that stands still hears no other signal.
    kill(pid, "SIGKILL");
  } catch (error) {
    return errorOf(error) === "ESRCH" ? "gone" : "stays";
  }
  for (const end = Date.now() + GONE_MS; Date.now() < end; await delay(20))
    if ((await beganOf(pid)) !== began) return "ended";
  return "stays";
}

export function linux(proc: string, uid: number, kill: Kill = process.kill.bind(process)): System {
  /** The fields behind the name of the program, which can hold spaces and brackets itself. */
  const beganOf = async (pid: number) => {
    const line = await readFile(join(proc, String(pid), "stat"), "utf8").catch(() => null);
    const fields = line?.slice(line.lastIndexOf(")") + 2).split(" ") ?? [];
    // The state (3) and the start (22) of proc(5). One that only waits for its parent has ended.
    return fields[0] === "Z" ? null : (fields[19] ?? null);
  };
  const seen = async (pid: number, name: string): Promise<Seen | null> => {
    const folder = join(proc, String(pid));
    try {
      if ((await stat(folder)).uid !== uid) return null;
      const [program = "", ...args] = (await readFile(join(folder, "cmdline"), "utf8")).split("\0");
      const began = basename(program) === name ? await beganOf(pid) : null;
      return began === null ? null : { pid, began, args: args.join(" ").trimEnd() };
    } catch {
      // It ended while it was looked at.
      return null;
    }
  };
  return {
    async all(name) {
      const pids = (await readdir(proc)).filter((one) => /^\d+$/.test(one)).map(Number);
      const found = await Promise.all(pids.map((pid) => seen(pid, name)));
      return found.filter((one) => one !== null);
    },
    end: (host) => endByNumber(host, beganOf, kill),
  };
}

export type Run = (program: string, args: readonly string[]) => Promise<string>;

export function mac(run: Run, uid: number, kill: Kill = process.kill.bind(process)): System {
  const ps = (...args: string[]) => run("/bin/ps", ["-ww", ...args]);
  const beganOf = async (pid: number) => {
    // `ps` fails when there is no such process.
    const line = await ps("-o", "stat=,lstart=", "-p", String(pid)).catch(() => "");
    const [, state = "Z", began = ""] = /^\s*(\S+)\s+(.+?)\s*$/m.exec(line) ?? [];
    return state.startsWith("Z") ? null : String(Date.parse(began));
  };
  return {
    async all(name) {
      // Both can hold spaces, so each is the last column of a list of its own.
      const [programs, commands] = await Promise.all([
        ps("-U", String(uid), "-o", "pid=,comm="),
        ps("-U", String(uid), "-o", "pid=,lstart=,command="),
      ]);
      const own = new Map<number, string>();
      for (const line of linesOf(programs)) {
        const [, pid, program = ""] = /^\s*(\d+)\s+(.*?)\s*$/.exec(line) ?? [];
        if (basename(program) === name) own.set(Number(pid), program);
      }
      return linesOf(commands).flatMap((line): Seen[] => {
        const parts = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*?)\s*$/.exec(line);
        const pid = Number(parts?.[1]);
        const program = own.get(pid);
        const command = parts?.[3] ?? "";
        if (program === undefined || !command.startsWith(`${program} `)) return [];
        const args = command.slice(program.length + 1);
        return [{ pid, began: String(Date.parse(parts?.[2] ?? "")), args }];
      });
    },
    end: (host) => endByNumber(host, beganOf, kill),
  };
}

// ---- Windows --------------------------------------------------------------------------------

/** The PowerShell every Windows has. No name of a program is looked up for it. */
export const powerShell = (env: NodeJS.ProcessEnv): string =>
  win32.join(
    env.SystemRoot || "C:\\Windows",
    ...["System32", "WindowsPowerShell", "v1.0", "powershell.exe"],
  );

export function windows(run: Run, env: NodeJS.ProcessEnv): System {
  // Single quotes alone, because the script is one argument of a command line.
  const ask = (script: string) =>
    run(powerShell(env), [
      ...["-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-Command"],
      `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; ${script}`,
    ]);
  return {
    async all(name) {
      // The system shows the command line of a process to its own user alone.
      const output = await ask(
        `Get-CimInstance Win32_Process -Filter 'Name=''${name}''' | Where-Object { $_.CommandLine } | ` +
          `ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.CreationDate.ToFileTimeUtc(), $_.CommandLine }`,
      );
      return linesOf(output).flatMap((line): Seen[] => {
        const parts = /^(\d+) (\d+) \s*(?:"[^"]*"|\S+)\s+(.*?)\s*$/.exec(line);
        if (!parts) return [];
        const [, pid, began = "", args = ""] = parts;
        // No path has a quotation mark here: they only hold one with spaces together.
        return [{ pid: Number(pid), began, args: args.replaceAll('"', "") }];
      });
    },
    async end({ pid, began }) {
      // The process is held before its beginning is read, so nobody else gets its number meanwhile.
      // The two sources of that time differ by less than a millisecond (10,000 of its units).
      const output = await ask(
        `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` +
          `if (-not $p) { 'gone'; exit }; ` +
          `try { $null = $p.Handle; $at = $p.StartTime.ToFileTimeUtc() } ` +
          `catch { if ($p.HasExited) { 'gone' } else { 'other' }; exit }; ` +
          `if ([Math]::Abs($at - ${began}) -ge 10000) { 'other'; exit }; ` +
          `if ($p.HasExited) { 'gone'; exit }; ` +
          `try { $p.Kill() } catch { 'stays'; exit }; ` +
          `if ($p.WaitForExit(${GONE_MS})) { 'ended' } else { 'stays' }`,
      );
      const said = output.trim();
      return said === "ended" || said === "gone" || said === "other" ? said : "stays";
    },
  };
}

// ---- the system this runs on ----------------------------------------------------------------

const runs: Run = (program, args) => {
  // `ps` writes the month of a date in English, and the letters of every language as they are: with
  // "C" for all of it, a data folder with a Korean name comes back in a notation of its own.
  const env: NodeJS.ProcessEnv = { ...process.env, LC_TIME: "C", LC_CTYPE: "UTF-8" };
  delete env.LC_ALL;
  return outputOf(program, args, { timeout: LOOK_MS, maxBuffer: 16 * 1024 * 1024, env });
};

export function systemOf(platform: Platform): System {
  const uid = process.getuid?.() ?? 0;
  if (platform === "win32") return windows(runs, process.env);
  return platform === "darwin" ? mac(runs, uid) : linux("/proc", uid);
}

/** `name`: the program of a host, or that of a stand-in. */
export function processesOf(
  platform: Platform = process.platform,
  system: System = systemOf(platform),
  name: string = hostFileName(platform),
): Processes {
  const spelled = (args: string) => (platform === "win32" ? args.toLowerCase() : args);
  return {
    async find(root) {
      const wanted = spelled(`serve --root ${root} --window on`);
      const found = (await system.all(name)).filter(({ args }) => spelled(args) === wanted);
      // One that was started a moment ago ends when it finds the lock of the other.
      const [first] = found.toSorted((a, b) => Number(a.began) - Number(b.began));
      return first ? { pid: first.pid, began: first.began } : null;
    },
    end: (host) => system.end(host),
  };
}
