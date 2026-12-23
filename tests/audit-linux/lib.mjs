// Shared helpers of the Linux audit: unpack an archive into a fresh folder, start the unpacked
// app with its own home and data folder, talk to it through window.lemon, list processes and
// sockets, and clean up. Every app started here has LEMON_EXTERNAL_PROVIDERS=off.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";

export { delay };
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const sha256File = (file) => sha256(readFileSync(file));

/** Unpack the archive into <tmp>/lemon-audit-XXXX/LEMON 감사 é/app and check its manifest. */
export function unpack(archive) {
  const top = mkdtempSync(join(tmpdir(), "lemon-audit-"));
  const dir = join(top, "LEMON 감사 é");
  const appDir = join(dir, "app");
  mkdirSync(appDir, { recursive: true });
  const done = spawnSync("tar", ["-xzf", archive], { cwd: appDir, encoding: "utf8" });
  if (done.status !== 0) throw new Error("tar failed: " + done.stderr);
  const [name] = readdirSync(appDir);
  const stage = join(appDir, name);
  const manifest = JSON.parse(readFileSync(join(stage, "lemon-build.json"), "utf8"));
  const differs = Object.entries(manifest.sha256)
    .filter(([file, expected]) => sha256File(join(stage, file)) !== expected)
    .map(([file]) => file);
  return { top, dir, appDir, stage, manifest, differs };
}

/** A profile of its own inside the unpacked folder: home, tmp and a data folder. */
export function makeBox(pack, label = "p") {
  const dir = join(pack.dir, label);
  const box = {
    pack,
    dir,
    home: join(dir, "home"),
    tmp: join(dir, "tmp"),
    data: join(dir, "home", "LEMON data"),
  };
  box.host = join(box.data, "host");
  for (const folder of [box.home, box.tmp]) mkdirSync(folder, { recursive: true });
  return box;
}

export function boxEnv(box, extra = {}) {
  const base = { ...process.env };
  for (const key of Object.keys(base)) {
    if (/^(LEMON_|ELECTRON_|ANTHROPIC|OPENAI|CLAUDE_|CODEX_)/.test(key)) delete base[key];
  }
  // No way to the desktop session of the person running the audit: no Wayland socket, no
  // session bus, a runtime folder of its own. The window goes to the X display (Xvfb).
  delete base.WAYLAND_DISPLAY;
  delete base.DBUS_SESSION_BUS_ADDRESS;
  delete base.SSH_AUTH_SOCK;
  delete base.GNOME_KEYRING_CONTROL;
  const runtime = join(box.dir, "runtime");
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const env = {
    ...base,
    XDG_RUNTIME_DIR: runtime,
    XDG_SESSION_TYPE: "x11",
    HOME: box.home,
    XDG_CONFIG_HOME: join(box.home, ".config"),
    XDG_CACHE_HOME: join(box.home, ".cache"),
    XDG_DATA_HOME: join(box.home, ".local", "share"),
    XDG_STATE_HOME: join(box.home, ".local", "state"),
    TMPDIR: box.tmp,
    ELECTRON_OZONE_PLATFORM_HINT: "x11",
    LEMON_DATA_DIR: box.data,
    ...extra,
  };
  if (extra.LEMON_DATA_DIR === null) delete env.LEMON_DATA_DIR;
  // Never on: no model may be called.
  env.LEMON_EXTERNAL_PROVIDERS = "off";
  return env;
}

/** Start the unpacked program through its start script, as INSTALL.md says. */
export async function launch(box, { env = {}, args = [], ready = true, stage } = {}) {
  const start = join(stage || box.pack.stage, box.pack.manifest.start);
  const app = await _electron.launch({
    executablePath: start,
    chromiumSandbox: true,
    args: ["--ozone-platform=x11", ...args],
    cwd: box.tmp,
    timeout: 60000,
    env: boxEnv(box, env),
  });
  const child = app.process();
  const page = await app.firstWindow({ timeout: 60000 });
  // The page behaves as a focused one even when Xvfb gives the focus elsewhere.
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.detach();
  } catch {
    // Not needed for the checks that read the host only.
  }
  if (ready) {
    await watchStatus(page).catch(() => {});
    await connected(page);
  }
  return { app, page, child, box };
}

/**
 * From the moment the status bar exists, keep in window.__statusTimeline what the status bar and
 * the New Project buttons said, and when (item 11: never Connected while New Project is off).
 */
export async function watchStatus(page, ms = 60000) {
  await page.locator("footer.statusbar").waitFor({ state: "attached", timeout: ms });
  await page.evaluate(() => {
    if (window.__statusTimeline) return;
    const timeline = (window.__statusTimeline = []);
    let last = "";
    const sample = () => {
      const status = document.querySelector("footer.statusbar")?.textContent ?? "(no status bar)";
      const buttons = [...document.querySelectorAll('[aria-label="New Project"]')].map((b) =>
        b.getAttribute("aria-disabled") === "true" || b.disabled ? "off" : "on",
      );
      const now = status + " | New Project " + (buttons.join("/") || "(none)");
      if (now === last) return;
      last = now;
      timeline.push({ at: Math.round(performance.now()), status, newProject: buttons });
      if (timeline.length > 400) timeline.shift();
    };
    new MutationObserver(sample).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-disabled", "disabled"],
    });
    sample();
  });
}

/** Every reply the bridge gave to the audit, to scan for paths, the user name and key bytes. */
export const replies = [];

export async function connected(page, ms = 60000) {
  await page.waitForFunction(
    () => document.querySelector("footer.statusbar")?.textContent?.includes("Connected"),
    undefined,
    { timeout: ms },
  );
}

/** The reply envelope of one bridge call. */
export async function call(page, method, params = {}, options) {
  const reply = await page.evaluate(
    ([m, p, o]) => window.lemon.call(m, p, o),
    [method, params, options],
  );
  if (replies.length < 20000) replies.push(JSON.stringify(reply));
  return reply;
}

/**
 * The bridge of the host program (lemon-host client --root <host>): writes the given lines (strings
 * or Buffers, each followed by a line feed) and resolves the reply lines it printed.
 */
export function bridge(box, lines, ms = 30000) {
  const exe = join(box.pack.stage, "resources", "bin", "lemon-host");
  return new Promise((done) => {
    const child = spawn(exe, ["client", "--root", box.host], {
      env: { PATH: process.env.PATH, LEMON_EXTERNAL_PROVIDERS: "off", HOME: box.home },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), ms);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, lines: out.split("\n").filter(Boolean), err });
    });
    child.stdin.on("error", () => {});
    (async () => {
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const bytes = Buffer.isBuffer(line) ? line : Buffer.from(line);
        for (let at = 0; at < bytes.length; at += 1 << 20) {
          if (!child.stdin.write(bytes.subarray(at, at + (1 << 20))))
            await new Promise((r) => child.stdin.once("drain", r));
        }
        child.stdin.write("\n");
        // One request at a time, as the protocol says: wait for its reply line.
        const want = index + 1;
        const end = Date.now() + ms;
        while (out.split("\n").filter(Boolean).length < want && Date.now() < end) {
          if (child.exitCode !== null) break;
          await delay(50);
        }
      }
      child.stdin.end();
    })();
  });
}
/** The result of a call that must succeed. */
export async function must(page, method, params = {}, options) {
  const reply = await call(page, method, params, options);
  if (!reply || !reply.ok) {
    const error = new Error(method + " refused: " + JSON.stringify(reply?.error ?? reply));
    error.reply = reply;
    throw error;
  }
  return reply.result;
}

export async function quit(run, ms = 20000) {
  if (run.child.exitCode !== null || run.child.signalCode !== null) return true;
  const gone = new Promise((done) => run.child.once("exit", done));
  await run.app.close().catch(() => {});
  await Promise.race([gone, delay(ms)]);
  return run.child.exitCode !== null || run.child.signalCode !== null;
}

/** Every process: { pid, ppid, started (ms since boot), exe, line, argv }, read from /proc. */
export function processTable() {
  const found = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const stat = readFileSync("/proc/" + name + "/stat", "utf8");
      const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const argv = readFileSync("/proc/" + name + "/cmdline", "utf8")
        .split("\0")
        .filter(Boolean);
      let exe = "";
      try {
        exe = readlinkSync("/proc/" + name + "/exe");
      } catch {
        // Not ours.
      }
      found.push({
        pid,
        ppid: Number(rest[1]),
        state: rest[0],
        // The name the kernel keeps, also for a process that has ended and waits to be reaped.
        comm: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")),
        started: (Number(rest[19]) * 1000) / 100,
        exe,
        argv,
        line: argv.join(" "),
      });
    } catch {
      // Gone meanwhile.
    }
  }
  return found;
}
/** Processes whose program or command line names the folder. */
export function processesIn(folder) {
  return processTable().filter(
    (p) => p.pid !== process.pid && (p.line.includes(folder) || p.exe.includes(folder)),
  );
}
export function hostProcesses(folder) {
  return processesIn(folder).filter((p) => /lemon-host/.test(p.exe + " " + p.line));
}
export function serveHosts(box) {
  return hostProcesses(box.pack.dir).filter(
    (p) => p.line.includes(" serve ") && p.line.includes(box.host),
  );
}
/** The processes started from the host program with the stand-in command. */
export function standIns(folder) {
  return hostProcesses(folder).filter((p) => / stand-in\b/.test(p.line));
}
export function descendants(pid, table = processTable()) {
  const found = [];
  const walk = (parent) => {
    for (const p of table)
      if (p.ppid === parent) {
        found.push(p);
        walk(p.pid);
      }
  };
  walk(pid);
  return found;
}

/** The inet sockets (TCP and UDP, any state) of the given process ids, from ss. */
export function inetSockets(pids) {
  const out =
    spawnSync("ss", ["-tuanpH"], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } })
      .stdout || "";
  const wanted = new Set(pids.map(Number));
  return out
    .split("\n")
    .filter((line) => [...line.matchAll(/pid=(\d+)/g)].some((m) => wanted.has(Number(m[1]))));
}
/** The socket inodes and names a process holds, from /proc. */
export function openSockets(pid) {
  const found = [];
  try {
    for (const fd of readdirSync("/proc/" + pid + "/fd")) {
      try {
        const target = readlinkSync("/proc/" + pid + "/fd/" + fd);
        if (target.startsWith("socket:")) found.push(target);
      } catch {
        // Closed meanwhile.
      }
    }
  } catch {
    // Gone.
  }
  return found;
}

export function killAll(folder) {
  for (const { pid } of processesIn(folder)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone.
    }
  }
}

export async function waitFor(what, test, ms = 20000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting for " + what);
    await delay(step);
  }
}

/** Every file under a folder: relative path, size and mode. */
export function listFiles(folder, base = folder) {
  const found = [];
  if (!existsSync(folder)) return found;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const st = statSync(path, { throwIfNoEntry: false });
    found.push({
      path: path.slice(base.length + 1),
      dir: entry.isDirectory(),
      size: st ? st.size : 0,
      mode: st ? (st.mode & 0o777).toString(8) : "",
    });
    if (entry.isDirectory()) found.push(...listFiles(path, base));
  }
  return found;
}

export function removeTop(pack) {
  killAll(pack.top);
  rmSync(pack.top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  return !existsSync(pack.top);
}

/** A client-side ID in the alphabet of id. */
let counter = 0;
export const freshId = (prefix = "a") =>
  prefix + "-" + Date.now().toString(36) + "-" + (++counter).toString(36);
