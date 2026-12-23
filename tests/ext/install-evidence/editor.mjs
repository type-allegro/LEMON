// What tests/ext/install-evidence.mjs and tests/ext/cursor-editor.mjs share: an installed editor
// (VS Code or Cursor) started the way a person starts it, on a display of its own, and driven
// through the DevTools protocol on 127.0.0.1 with Playwright. No extension of ours runs beside
// LEMON in that window, so a frame shows what a person sees.
//
// Only processes whose command line names the run's own folder are listed or stopped here.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { openVsix } from "../../../scripts/check-listing.mjs";

export { sleep };
export const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const FRAME = { width: 1600, height: 1000 };
/** A frame of a real screen has thousands of colors; a blank or loading one far fewer. */
const MIN_COLORS = 1500;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const seconds = (ms) => (ms / 1000).toFixed(1) + " s";

// ------------------------------------------------------------------------------- arguments

export function options(argv) {
  const value = (name) => {
    const eq = argv.find((a) => a.startsWith("--" + name + "="));
    if (eq) return eq.slice(name.length + 3);
    const i = argv.indexOf("--" + name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return { value, flag: (name) => argv.includes("--" + name) };
}

/**
 * On Linux the command runs again under xvfb-run, so no window reaches the person's screen. The
 * first process waits for the second, whose own handlers clean up on Ctrl+C. Returns only in the
 * process that has the display.
 */
export async function onOwnDisplay(variable) {
  if (process.env[variable] === "1") return;
  if (spawnSync("xvfb-run", ["--help"], { stdio: "ignore" }).status !== 0)
    throw new Error("xvfb-run is not installed: the window needs a display of its own.");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => undefined);
  const screen = "-screen 0 " + FRAME.width + "x" + FRAME.height + "x24";
  const child = spawn(
    "xvfb-run",
    ["-a", "-s", screen, process.execPath, ...process.argv.slice(1)],
    { stdio: "inherit", env: { ...process.env, [variable]: "1" } },
  );
  const code = await new Promise((done) => child.on("close", (c) => done(c ?? 1)));
  process.exit(code);
}

// -------------------------------------------------------------------------------- the VSIX

/** The release VSIX of this machine in out/, with what vsix.json says about it. */
export function releaseVsix(given) {
  const manifest = JSON.parse(readFileSync(join(repo, "extension", "package.json"), "utf8"));
  const target = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
  const name = "lemon-vscode-" + manifest.version + "-" + target + ".vsix";
  const path = given ? resolve(given) : join(repo, "out", name);
  if (!existsSync(path))
    throw new Error("No VSIX at " + path + ". Build it with: node scripts/package-extension.mjs");
  const sha = sha256(readFileSync(path));
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  let built = null;
  try {
    const record = JSON.parse(readFileSync(join(repo, ".lemon-dev", "beta", "vsix.json"), "utf8"));
    if (record.files.some((f) => f.sha256 === sha)) built = record.commit;
  } catch {
    // No record: the evidence says so.
  }
  const model = openVsix(path);
  const host = model.files.get("extension/bin/" + target + "/lemon-host");
  if (!host) throw new Error("The VSIX holds no host for " + target + ".");
  return {
    path,
    name: relative(repo, path),
    sha,
    size: statSync(path).size,
    target,
    version: manifest.version,
    id: manifest.publisher + "." + manifest.name,
    head,
    built,
    hostSha: sha256(host.read()),
    model,
  };
}

/** One line that says which commit the VSIX is from. */
export const vsixLine = (v) =>
  "`" +
  v.name +
  "` (" +
  v.size +
  " bytes, SHA-256 `" +
  v.sha +
  "`), " +
  (v.built
    ? "built from commit `" + v.built + "` by scripts/package-extension.mjs"
    : "of an unrecorded commit (.lemon-dev/beta/vsix.json does not name this file)") +
  (v.built && v.built !== v.head ? "; HEAD is `" + v.head + "`" : "");

// ------------------------------------------------------------------------------- processes

/** The processes whose command line names `folder`, this one and its parents left out. */
export function processesOf(folder) {
  const own = new Set();
  for (let pid = process.pid; pid > 1;) {
    own.add(pid);
    try {
      pid = Number(/^PPid:\s+(\d+)/m.exec(readFileSync("/proc/" + pid + "/status", "utf8"))[1]);
    } catch {
      break;
    }
  }
  const text = spawnSync("pgrep", ["-af", "--", folder], { encoding: "utf8" }).stdout ?? "";
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ pid: Number(line.split(" ", 1)[0]), line: line.replace(/^\d+ /, "") }))
    .filter((p) => p.pid > 0 && !own.has(p.pid));
}

export function signal(processes, name) {
  for (const { pid } of processes) {
    try {
      process.kill(pid, name);
    } catch {
      // Gone already.
    }
  }
}

/** Ends what the run started and is still there; resolves with what had to be ended. */
export async function endAll(folder) {
  const left = processesOf(folder);
  signal(left, "SIGTERM");
  for (let i = 0; i < 30 && processesOf(folder).length > 0; i += 1) await sleep(100);
  signal(processesOf(folder), "SIGKILL");
  if (left.length > 0) await sleep(300);
  return left;
}

export async function until(what, probe, ms = 30_000, interval = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > end) throw new Error("Timed out waiting for " + what + ".");
    await sleep(interval);
  }
}

// -------------------------------------------------------------------------------- commands

/** Runs commands and keeps each with its exit code, output and time, for the evidence file. */
export class Commands {
  constructor(scrub) {
    this.scrub = scrub;
    this.list = [];
  }

  /** `shown` is the command as a person types it, when it is not just the program and arguments. */
  run(program, args, { env, cwd, shown, ok = [0], timeout = 180_000 } = {}) {
    const started = Date.now();
    const r = spawnSync(program, args, { env, cwd, encoding: "utf8", timeout, maxBuffer: 1 << 28 });
    const output = ((r.stdout ?? "") + (r.stderr ?? "")).trimEnd();
    const entry = {
      command: this.scrub(shown ?? [program, ...args].join(" ")),
      exit: r.status,
      ms: Date.now() - started,
      output: this.scrub(output),
      stdout: r.stdout ?? "",
    };
    this.list.push(entry);
    console.log("$ " + entry.command + "  -> " + entry.exit + " in " + seconds(entry.ms));
    if (!ok.includes(r.status))
      throw new Error(entry.command + " exited " + r.status + ": " + entry.output.slice(-600));
    return entry;
  }

  /** A command that is not awaited here (the window): kept without an exit code. */
  note(command, output = "") {
    this.list.push({ command: this.scrub(command), exit: null, ms: null, output });
    console.log("$ " + this.scrub(command));
  }
}

// ---------------------------------------------------------------------------------- the host

/**
 * Requests to the host of a journal root, through the `lemon-host client` the extension itself uses
 * (one JSON line in, one out).
 */
export function hostClient(root, env) {
  const child = spawn(join(root, "bin", "lemon-host"), ["client", "--root", root], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map();
  let buffer = "";
  let next = 1;
  let closed = null;
  child.stdin.on("error", () => undefined);
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (;;) {
      const at = buffer.indexOf("\n");
      if (at < 0) return;
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const call = waiting.get(message.id);
      if (!call) continue;
      waiting.delete(message.id);
      if (message.error) call.reject(new Error(call.method + ": " + JSON.stringify(message.error)));
      else call.resolve(message.result);
    }
  });
  child.on("close", (code) => {
    closed = code ?? 1;
    for (const call of waiting.values())
      call.reject(new Error("The host client ended with exit " + closed + "."));
    waiting.clear();
  });
  return {
    rpc(method, params) {
      if (closed !== null) return Promise.reject(new Error("The host client has ended."));
      const id = String(next++);
      return new Promise((done, reject) => {
        waiting.set(id, { resolve: done, reject, method });
        child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", id, protocol: 1, method, params }) + "\n",
        );
      });
    },
    async close() {
      child.stdin.end();
      child.kill();
      await sleep(50);
    },
  };
}

/**
 * A client of the host once it answers. The process of a host is there a moment before it listens,
 * and a client that finds none ends with exit 5 (docs/extension.md section 2.3).
 */
export function connectedClient(root, env) {
  return until("the host to answer", async () => {
    const client = hostClient(root, env);
    try {
      await client.rpc("journal.status", {});
      return client;
    } catch (error) {
      await client.close();
      if (/exit 5\b/.test(error.message)) return undefined;
      throw error;
    }
  });
}

// --------------------------------------------------------------------------------- the editor

/**
 * An editor window driven over the DevTools protocol. `program` is started with `args`; Chromium
 * writes the port it chose on 127.0.0.1 to `<userData>/DevToolsActivePort`.
 */
export class Editor {
  constructor({ program, args, env, userData, windowClass, log }) {
    Object.assign(this, { program, args, env, userData, windowClass, log });
    this.lines = [];
  }

  async start() {
    const portFile = join(this.userData, "DevToolsActivePort");
    rmSync(portFile, { force: true });
    this.started = Date.now();
    this.child = spawn(this.program, [...this.args, "--remote-debugging-port=0"], {
      env: this.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.exited = new Promise((done) =>
      this.child.on("close", (code, name) => {
        this.ended = { code, signal: name };
        done(this.ended);
      }),
    );
    const keep = (chunk) => {
      this.lines.push(...chunk.toString("utf8").split("\n").filter(Boolean));
      if (this.lines.length > 2000) this.lines.splice(0, this.lines.length - 2000);
    };
    this.child.stdout.on("data", keep);
    this.child.stderr.on("data", keep);
    this.port = await until(
      "the DevTools port of the editor",
      () => {
        if (this.ended)
          throw new Error("The editor ended early: " + this.lines.slice(-20).join("\n"));
        if (!existsSync(portFile)) return undefined;
        return Number(readFileSync(portFile, "utf8").split("\n")[0]) || undefined;
      },
      60_000,
    );
    const { chromium } = await import("playwright");
    this.browser = await until(
      "the DevTools connection",
      () => chromium.connectOverCDP("http://127.0.0.1:" + this.port).catch(() => undefined),
      60_000,
      500,
    );
    this.page = await until(
      "the workbench window",
      async () => {
        for (const page of this.pages()) {
          if (
            (await page
              .locator(".monaco-workbench")
              .count()
              .catch(() => 0)) > 0
          )
            return page;
        }
        return undefined;
      },
      90_000,
      300,
    );
    await this.size();
    return this;
  }

  pages() {
    return this.browser.contexts().flatMap((context) => context.pages());
  }

  /** Makes every window of the editor as large as the display. */
  async size() {
    const found = spawnSync("xdotool", ["search", "--onlyvisible", "--class", this.windowClass], {
      env: this.env,
      encoding: "utf8",
    });
    for (const id of (found.stdout ?? "").trim().split("\n").filter(Boolean)) {
      spawnSync(
        "xdotool",
        [
          ...["windowmove", id, "0", "0"],
          ...["windowsize", id, String(FRAME.width), String(FRAME.height)],
        ],
        { env: this.env },
      );
    }
    await sleep(800);
  }

  /** Runs a command from the Command Palette by its title, as a person does. */
  async command(title) {
    const box = this.page.locator(".quick-input-widget input");
    await this.page.keyboard.press("Escape");
    await this.page.keyboard.press("F1");
    await box.first().waitFor({ state: "visible", timeout: 15_000 });
    await box.first().fill(">" + title);
    const row = this.page
      .locator(".quick-input-list .monaco-list-row")
      .filter({ hasText: title })
      .first();
    await row.waitFor({ state: "visible", timeout: 15_000 });
    await row.click();
    this.log("ran " + title + " from the Command Palette");
  }

  /** The LEMON webviews that are shown now, as { frame, text }. */
  async lemonViews() {
    const out = [];
    for (const frame of this.page.frames()) {
      if (!/^vscode-webview:/.test(frame.url())) continue;
      const seen = await frame
        .evaluate(() => {
          const root = document.getElementById("root");
          if (!root || window.innerWidth === 0 || window.innerHeight === 0) return null;
          return { text: document.body.innerText, width: window.innerWidth };
        })
        .catch(() => null);
      if (seen) out.push({ frame, ...seen });
    }
    return out;
  }

  /** The shown LEMON webview whose text matches, once there is one. */
  async lemonView(what, match, ms = 60_000) {
    return until(
      what,
      async () => (await this.lemonViews()).find((v) => match.test(v.text)),
      ms,
      300,
    );
  }

  /** Whether a LEMON webview that is shown still says or marks that it loads. */
  async loads() {
    for (const { frame } of await this.lemonViews()) {
      const busy = await frame
        .evaluate(() => document.querySelector('[aria-busy="true"], .codicon-loading') !== null)
        .catch(() => true);
      if (busy) return true;
    }
    return false;
  }

  /** Saves the window as a PNG over the DevTools protocol; a blank or loading frame fails. */
  async shot(file, page = this.page) {
    await until("LEMON to have loaded, for " + file, async () => !(await this.loads()), 30_000);
    const session = await page.context().newCDPSession(page);
    try {
      const { data } = await session.send("Page.captureScreenshot", { format: "png" });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, Buffer.from(data, "base64"));
    } finally {
      await session.detach().catch(() => undefined);
    }
    const [width, height, colors] = execFileSync("identify", ["-format", "%w %h %k", file], {
      encoding: "utf8",
    })
      .trim()
      .split(" ")
      .map(Number);
    if (colors < MIN_COLORS)
      throw new Error(file + " has " + colors + " colors: a blank or loading frame.");
    this.log("saved " + file + " (" + width + " x " + height + ", " + colors + " colors)");
    return { file, width, height, colors };
  }

  /** Quits as a person does (Ctrl+Q); a window that stays is ended by its process. */
  async quit() {
    if (!this.child || this.ended) return "ended by itself";
    await this.page?.keyboard.press("Control+q").catch(() => undefined);
    const done = await Promise.race([this.exited, sleep(15_000).then(() => null)]);
    await this.browser?.close().catch(() => undefined);
    if (done) return "quit with Ctrl+Q";
    this.child.kill("SIGTERM");
    const ended = await Promise.race([this.exited, sleep(10_000).then(() => null)]);
    if (!ended) this.child.kill("SIGKILL");
    return "ended with a signal: it did not quit on Ctrl+Q";
  }
}

// ---------------------------------------------------------------------------- files and text

/** Every path below `dir` that is not a folder, relative to it, sorted. */
export function filesBelow(dir, skip = () => false) {
  const out = [];
  const walk = (at) => {
    let entries = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(at, entry.name);
      const rel = relative(dir, path);
      if (skip(rel, entry)) continue;
      if (entry.isDirectory()) walk(path);
      else out.push(rel);
    }
  };
  if (existsSync(dir) && lstatSync(dir).isDirectory()) walk(dir);
  return out.sort();
}

export const programOf = (pid) => {
  try {
    return readlinkSync("/proc/" + pid + "/exe");
  } catch {
    return null;
  }
};

/** A markdown table; a pipe or a line break in a cell cannot break it. */
export function table(head, rows) {
  const cell = (v) =>
    String(v ?? "")
      .replaceAll("|", "\\|")
      .replace(/\s*\n\s*/g, " ");
  return [
    "| " + head.join(" | ") + " |",
    "| " + head.map(() => "---").join(" | ") + " |",
    ...rows.map((r) => "| " + r.map(cell).join(" | ") + " |"),
  ].join("\n");
}

/** Text in a fenced block. */
export const block = (text, language = "text") =>
  "```" + language + "\n" + text.trimEnd() + "\n```";

/** The commands of a run as one block: each with its exit code, time and output. */
export const commandBlock = (list) =>
  block(
    list
      .map((c) =>
        [
          "$ " + c.command,
          ...(c.output ? [c.output] : []),
          c.exit === null ? "# started" : "# exit " + c.exit + " in " + seconds(c.ms),
        ].join("\n"),
      )
      .join("\n\n"),
    "console",
  );

/** Replaces the paths of a run by the names the evidence uses for them, longest first. */
export function scrubber(pairs) {
  const list = pairs
    .filter(([from]) => from && from.length > 1)
    .sort((a, b) => b[0].length - a[0].length);
  return (text) => {
    let out = String(text);
    for (const [from, to] of list) out = out.split(from).join(to);
    return out.replace(
      /[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9-]+\.[A-Za-z]{2,}(?!\.vsix)/g,
      "<email>",
    );
  };
}
