// Ending an older host that stays (docs/inside.md section 10, `Repairs (37)`). Every process that is
// ended here is a script this test started, and every host is a stand-in of the test.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostState } from "../../shared/bridge.ts";
import { setLanguage, tc } from "../../ui/l10n/index.ts";
import { HostError } from "./client.ts";
import {
  SENTENCES,
  linux,
  mac,
  powerShell,
  processesOf,
  systemOf,
  windows,
  type Ending,
  type HostProcess,
  type Processes,
  type Run,
} from "./end.ts";
import { HostLink } from "./link.ts";

let base: string;
const children = new Set<ChildProcess>();

beforeEach(() => void (base = mkdtempSync(join(tmpdir(), "lemon end 끝 "))));
afterEach(async () => {
  setLanguage("en");
  await Promise.all([...children].map(stop));
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
});

const hasEnded = ({ exitCode, signalCode }: ChildProcess) =>
  exitCode !== null || signalCode !== null;
async function stop(child: ChildProcess): Promise<void> {
  children.delete(child);
  if (hasEnded(child)) return;
  const over = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await over;
}

/** A script that runs until it is ended, with the arguments a window gives a host. */
async function standIn(root: string): Promise<ChildProcess> {
  // Node reads its own words first, so the script has the name of the word a host has there.
  writeFileSync(join(base, "serve"), 'process.stdout.write("here"); setInterval(() => {}, 1000);');
  const child = spawn(process.execPath, ["serve", "--root", root, "--window", "on"], {
    cwd: base,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.add(child);
  await new Promise((done, fail) => {
    child.stdout!.once("data", done);
    child.once("error", fail);
  });
  return child;
}

describe("the process of a host, on this system", () => {
  const { platform } = process;
  const processes = processesOf(platform, systemOf(platform), basename(process.execPath));

  it("is found by its data folder, ended, and gone then", { timeout: 60_000 }, async () => {
    const root = join(base, "자료 data");
    const [child, other] = await Promise.all([standIn(root), standIn(join(base, "another"))]);
    const [found, none] = await Promise.all([
      processes.find(root),
      processes.find(join(base, "nobody")),
    ]);
    expect(none).toBeNull();
    expect(found).toEqual({ pid: child.pid, began: expect.stringMatching(/^\d+$/) });
    // Its number belongs to a process that began at another time: a stranger's.
    const stranger = { ...found!, began: String(BigInt(found!.began) - 100_000_000n) };
    expect(await processes.end(stranger)).toBe("other");
    expect(hasEnded(child)).toBe(false);
    expect(await processes.end(found!)).toBe("ended");
    await vi.waitFor(() => expect(hasEnded(child)).toBe(true));
    expect(await processes.end(found!)).toMatch(/^(gone|other)$/);
    expect(hasEnded(other)).toBe(false);
  });
});

describe("what each system is asked", () => {
  const HOST = "/home/a b/.local/share/lemonade/bin/lemonade-host";
  const ROOT = "/home/a b/.local/share/lemonade";
  const wanted = `serve --root ${ROOT} --window on`;

  it("reads /proc on Linux, and takes the first of two", async () => {
    const proc = join(base, "proc");
    const uid = process.getuid?.() ?? 0;
    const put = (pid: number, began: number, words: string[], state = "S") => {
      const folder = join(proc, String(pid));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "cmdline"), words.map((word) => word + "\0").join(""));
      const rest = [state, ...Array.from({ length: 18 }, () => 0), began, 0].join(" ");
      writeFileSync(join(folder, "stat"), `${pid} (a) b (c) ${rest}\n`);
    };
    const serve = ["serve", "--root", ROOT, "--window", "on"];
    put(1, 1, ["/sbin/init"]);
    put(90, 5000, [HOST, ...serve]);
    put(812, 1200, [HOST, ...serve]);
    put(813, 100, [HOST, "client", "--root", ROOT]);
    put(814, 100, [HOST, "serve", "--root", `${ROOT}-2`, "--window", "on"]);
    put(815, 100, ["/bin/sh", "-c", `${HOST} ${wanted}`]);
    put(816, 100, ["/usr/bin/other-host", ...serve]);
    mkdirSync(join(proc, "self"));
    const killed: [number, string][] = [];
    const kill = (pid: number, signal: string) => {
      killed.push([pid, signal]);
      put(pid, 1200, [HOST, ...serve], "Z");
    };
    const processes = processesOf("linux", linux(proc, uid, kill), "lemonade-host");
    const host = await processes.find(ROOT);
    expect(host).toEqual({ pid: 812, began: "1200" });
    expect(await processes.find("/home/a")).toBeNull();
    expect(await processes.end({ pid: 812, began: "1199" })).toBe("other");
    expect(await processes.end({ pid: 7, began: "1200" })).toBe("gone");
    expect(killed).toEqual([]);
    expect(await processes.end(host!)).toBe("ended");
    expect(killed).toEqual([[812, "SIGKILL"]]);
    // The files of somebody else.
    const others = processesOf("linux", linux(proc, uid + 1, kill), "lemonade-host");
    expect(await others.find(ROOT)).toBeNull();
  });

  it("asks ps on macOS, where a path can hold spaces", async () => {
    const root = "/Users/a/Library/Application Support/lemonade";
    const host = `${root}/bin/lemonade-host`;
    const line = `serve --root ${root} --window on`;
    let state = "Ss";
    const asked: string[] = [];
    const run: Run = async (program, args) => {
      asked.push(program);
      if (args.includes("-p")) {
        if (state === "") throw new Error("exit 1");
        return `${state}   Tue Dec 29 09:05:07 2026    \n`;
      }
      return args.includes("pid=,comm=")
        ? `  501 ${host}\n  502 /bin/sh\n  503 ${host}\n`
        : `  501 Tue Dec 29 09:05:07 2026     ${host} ${line}\n` +
            `  502 Tue Dec  1 09:05:07 2026     /bin/sh -c ${host} ${line}\n` +
            `  503 Tue Dec  1 09:05:07 2026     ${host} client --root ${root}\n`;
    };
    const killed: number[] = [];
    const kill = (pid: number) => {
      killed.push(pid);
      state = "Z";
    };
    const processes = processesOf("darwin", mac(run, 501, kill), "lemonade-host");
    const found = await processes.find(root);
    expect(found?.pid).toBe(501);
    expect(Number(found?.began)).toBe(Date.parse("2026-12-29 09:05:07"));
    expect(await processes.end({ pid: 501, began: "1" })).toBe("other");
    expect(await processes.end(found!)).toBe("ended");
    state = "";
    expect(await processes.end(found!)).toBe("gone");
    expect(killed).toEqual([501]);
    expect(new Set(asked)).toEqual(new Set(["/bin/ps"]));
  });

  it("asks the PowerShell of Windows, which names a folder in any case", async () => {
    const root = "C:\\Users\\홍 길동\\AppData\\Local\\lemonade";
    const host = `"${root}\\bin\\lemonade-host.exe"`;
    let answer =
      `4120 134114955070000000 ${host} serve --root "${root}" --window on\r\n` +
      `4121 134114955060000000 ${host} client --root "${root}"\r\n` +
      `4122 134114955060000000 C:\\x\\lemonade-host.exe serve --root C:\\x --window on\r\n`;
    const asked: [string, string][] = [];
    const run: Run = async (program, args) => {
      asked.push([program, args.at(-1)!]);
      return answer;
    };
    const system = windows(run, { SystemRoot: "D:\\Windows" });
    const processes = processesOf("win32", system, "lemonade-host.exe");
    const found = await processes.find(root.toUpperCase());
    expect(found).toEqual({ pid: 4120, began: "134114955070000000" });
    expect(await processes.find("C:\\x")).toMatchObject({ pid: 4122 });
    for (const [said, ending] of [
      ["ended\r\n", "ended"],
      ["gone\r\n", "gone"],
      ["other\r\n", "other"],
      ["stays\r\n", "stays"],
      ["", "stays"],
    ] as const) {
      answer = said;
      expect(await processes.end(found!)).toBe(ending);
    }
    expect(asked[0]![0]).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(powerShell({})).toMatch(/^C:\\Windows\\/);
    // A quotation mark would end the argument that the script is.
    for (const [, script] of asked) expect(script).not.toContain('"');
  });
});

// ---- the link -------------------------------------------------------------------------------

/**
 * A program that answers for the host in `state.json`, which speaks as long as its process runs, and
 * does not end when it is asked to.
 */
const PLAYED = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [word] = process.argv.slice(2);
if (word !== "client") process.exit(1);
const now = () => JSON.parse(readFileSync(new URL("state.json", import.meta.url), "utf8"));
const runs = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (!runs(now().pid)) process.exit(5);
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const { pid, version, running, mute } = now();
  if (!runs(pid)) process.exit(6);
  const answers = {
    hello: { protocol: 1, version, started: 1, app: 1, methods: [] },
    "app.state": { seq: 1, running: 0 },
    shutdown: { stopping: true },
  };
  const result = answers[method];
  if (method === "shutdown") return process.stdout.write(JSON.stringify({ id, result }) + "\\n");
  if (method === "app.state") result.running = running;
  if (!mute || method !== "app.state") process.stdout.write(JSON.stringify({ id, result }) + "\\n");
});
`;

describe("End it", { timeout: 60_000 }, () => {
  let root: string;
  let link: HostLink;
  let states: HostState[];
  let host: ChildProcess;
  let ending: Ending | null;
  /** What the system says of the process, unless `ending` says how it ends. */
  let found: HostProcess | null;
  const put = (state: object) =>
    writeFileSync(
      join(base, "state.json"),
      JSON.stringify({ pid: host.pid, version: "0.1.0", running: 0, ...state }),
    );

  beforeEach(async () => {
    root = join(base, "data");
    mkdirSync(root);
    // Nothing can be installed there, so the window's own host is not started: the state says so.
    writeFileSync(join(root, "bin"), "");
    const bundled = join(base, "played.mjs");
    writeFileSync(bundled, PLAYED);
    host = await standIn(root);
    put({});
    ending = null;
    found = { pid: host.pid!, began: "1" };
    const processes: Processes = {
      find: async (folder) => (folder === root ? found : null),
      async end({ pid }) {
        expect(pid).toBe(host.pid);
        if (ending !== null) return ending;
        await stop(host);
        return "ended";
      },
    };
    states = [];
    link = new HostLink({
      root,
      version: "0.2.0",
      bundled,
      log: () => undefined,
      onState: (state) => states.push(state),
      onNews: () => undefined,
      processes,
      stopMs: 300,
    });
    await link.start();
    expect(link.current).toMatchObject({
      state: "failed",
      reason: "olderHost",
      version: "0.1.0",
      why: { code: "versions.older.stays" },
    });
    states.length = 0;
  });
  afterEach(() => link.close());

  const refused = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => null,
      (caught: unknown) => caught,
    );
    if (!(error instanceof HostError)) throw new Error(`No refusal: ${String(error)}`);
    return error.code;
  };
  /** The window went on to its own host, which cannot be installed in this folder. */
  const goesOn = () =>
    vi.waitFor(() => expect(states.at(-1)).toMatchObject({ reason: "install" }), 20_000);

  it("names the process and its work, ends it, and goes on with the window's own", async () => {
    put({ running: 2 });
    expect(await link.older()).toEqual({ version: "0.1.0", process: host.pid, running: 2 });
    expect(states).toEqual([]);
    expect(hasEnded(host)).toBe(false);
    expect(await link.endOlder()).toBeNull();
    expect(hasEnded(host)).toBe(true);
    await goesOn();
    expect(states[0]).toEqual({ state: "starting" });
  });

  it("does not know the work of a host that does not say it", async () => {
    put({ mute: true });
    expect(await link.older()).toMatchObject({ process: host.pid, running: null });
  });

  it("ends nothing when it is gone by then, says so, and goes on", async () => {
    await link.older();
    await stop(host);
    ending = "gone";
    expect(await refused(link.endOlder())).toBe("versions.end.gone");
    await goesOn();
    expect(await refused(link.older())).toBe("versions.end.gone");
  });

  it("ends nothing when another program has the number", async () => {
    await link.older();
    ending = "other";
    expect(await refused(link.endOlder())).toBe("versions.end.other");
    expect(hasEnded(host)).toBe(false);
  });

  it("says when the system did not end it, and stays with the notice", async () => {
    await link.older();
    ending = "stays";
    expect(await refused(link.endOlder())).toBe("versions.end.stays");
    expect(states).toEqual([]);
    // It can be tried again.
    ending = null;
    expect(await link.endOlder()).toBeNull();
    await goesOn();
  });

  it("ends no process that no question named, and none it does not find", async () => {
    expect(await refused(link.endOlder())).toBe("versions.end.unknown");
    found = null;
    expect(await refused(link.older())).toBe("versions.end.unknown");
    expect(await refused(link.endOlder())).toBe("versions.end.unknown");
    expect(hasEnded(host)).toBe(false);
    expect(states).toEqual([]);
  });
});

describe("the sentences", () => {
  it("are those of the window, in both languages", () => {
    for (const coded of SENTENCES) expect(tc(coded)).toBe(coded.text);
    setLanguage("ko");
    expect(SENTENCES.map(tc).every((text) => /[가-힣]/.test(text))).toBe(true);
  });
});
