// The Cursor window of tests/ext/cursor-editor.mjs: started as a person starts it on a display of its
// own (xvfb-run), looked at and typed into with X11 tools (xdotool, import), and asked through the
// helper extension (helper/) for commands and tabs. Cursor's release build refuses a DevTools port,
// and the run does not try to get around that.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FRAME,
  processesOf,
  repo,
  sha256,
  signal,
  sleep,
  until,
} from "../install-evidence/editor.mjs";
import { PROGRAM } from "./profile.mjs";

const MIN_COLORS = 1500;
const here = dirname(fileURLToPath(import.meta.url));

/** Packs the helper extension into `dir` and returns the VSIX. */
export function packHelper(dir) {
  const source = join(dir, "helper");
  mkdirSync(source, { recursive: true });
  for (const name of ["package.json", "extension.js"])
    copyFileSync(join(here, "helper", name), join(source, name));
  const out = join(dir, "helper.vsix");
  execFileSync(
    process.execPath,
    [
      join(repo, "node_modules", "@vscode", "vsce", "vsce"),
      ...["package", "--no-dependencies", "--skip-license", "--allow-missing-repository"],
      ...["--out", out],
    ],
    { cwd: source, stdio: "pipe" },
  );
  return out;
}

export class CursorWindow {
  /** `run` is the run's folder: every process of this Cursor names it. */
  constructor({ args, env, run, box, log }) {
    Object.assign(this, { args, env, run, box, log });
    this.lines = [];
    this.next = 1;
    mkdirSync(box, { recursive: true });
  }

  tool(program, args) {
    return spawnSync(program, args, { env: this.env, encoding: "utf8" });
  }

  windows() {
    const out = this.tool("xdotool", ["search", "--onlyvisible", "--class", "cursor"]).stdout ?? "";
    return out.trim().split("\n").filter(Boolean);
  }

  async start() {
    this.child = spawn(PROGRAM, this.args, { env: this.env, stdio: ["ignore", "pipe", "pipe"] });
    this.exited = new Promise((done) =>
      this.child.on("close", (code) => {
        this.ended = { code };
        done(this.ended);
      }),
    );
    const keep = (chunk) => {
      this.lines.push(...chunk.toString("utf8").split("\n").filter(Boolean));
      if (this.lines.length > 2000) this.lines.splice(0, this.lines.length - 2000);
    };
    this.child.stdout.on("data", keep);
    this.child.stderr.on("data", keep);
    this.id = await until(
      "Cursor's window",
      () => {
        if (this.ended) throw new Error("Cursor ended early: " + this.lines.slice(-8).join("\n"));
        return this.windows().at(-1);
      },
      90_000,
    );
    await sleep(1000);
    this.size();
    await this.answers();
    return this;
  }

  /** What the helper extension says about this Cursor, once it runs. */
  async answers() {
    this.about = await until(
      "the helper extension",
      () => this.ask("about", {}, 4000).catch(() => null),
      90_000,
    );
    return this.about;
  }

  /** Reloads the window as a person does with Developer: Reload Window. */
  async reload() {
    this.log("command workbench.action.reloadWindow");
    await this.ask("run", { command: "workbench.action.reloadWindow", wait: false }, 5000).catch(
      () => null,
    );
    await sleep(3000);
    await this.answers();
    this.size();
  }

  size() {
    this.id = this.windows().at(-1) ?? this.id;
    this.tool("xdotool", [
      ...["windowmove", this.id, "0", "0"],
      ...["windowsize", this.id, String(FRAME.width), String(FRAME.height)],
    ]);
    this.tool("xdotool", ["windowfocus", this.id]);
  }

  /** One question to the helper extension. */
  async ask(what, more = {}, ms = 30_000) {
    const name = String(this.next++).padStart(4, "0");
    const file = join(this.box, name + ".ask.json");
    writeFileSync(file + ".tmp", JSON.stringify({ what, ...more }));
    renameSync(file + ".tmp", file);
    const answer = join(this.box, name + ".answer.json");
    await until("Cursor's answer to " + what, () => existsSync(answer), ms, 100);
    const { ok, value, error } = JSON.parse(readFileSync(answer, "utf8"));
    if (!ok) throw new Error((more.command ?? what) + ": " + error);
    return value;
  }

  command(command, ...args) {
    this.log("command " + command);
    return this.ask("run", { command, args });
  }

  /** The tab in front whose webview type (or file) ends with `suffix`, once there is one. */
  tab(suffix, ms = 30_000) {
    return until(
      "the " + suffix + " tab in front",
      async () => (await this.ask("tabs")).find((t) => t.front && (t.type ?? "").endsWith(suffix)),
      ms,
      400,
    );
  }

  key(...keys) {
    this.tool("xdotool", ["windowfocus", this.id]);
    this.tool("xdotool", ["key", "--clearmodifiers", ...keys]);
  }

  type(text) {
    this.tool("xdotool", ["windowfocus", this.id]);
    this.tool("xdotool", ["type", "--clearmodifiers", "--delay", "15", text]);
  }

  click(x, y) {
    this.tool("xdotool", ["mousemove", String(x), String(y), "click", "1"]);
  }

  grab(file) {
    mkdirSync(dirname(file), { recursive: true });
    execFileSync("import", ["-window", "root", file], { env: this.env });
    return sha256(execFileSync("convert", [file, "-depth", "8", "rgb:-"], { maxBuffer: 1 << 26 }));
  }

  /**
   * Waits until LEMON has drawn the tab in front, and returns how long that took; null when it did
   * not within `ms`. No program can read a webview of a release build, but a tab that still says
   * "Loading…" at its top leaves the middle of the editor area in one color.
   */
  async drawn(ms = 60_000) {
    const began = Date.now();
    const look = join(this.box, "look.png");
    for (;;) {
      this.grab(look);
      const crop = ["-crop", "700x620+305+240", "+repage", "-format", "%k", "info:"];
      if (Number(execFileSync("convert", [look, ...crop], { encoding: "utf8" })) > 500)
        return Date.now() - began;
      if (Date.now() - began > ms) return null;
      await sleep(500);
    }
  }

  /** Saves the display once two pictures in a row are the same (at most `ms`); a blank one fails. */
  async shot(file, { ms = 12_000 } = {}) {
    const end = Date.now() + ms;
    let last = this.grab(file);
    for (;;) {
      await sleep(700);
      const now = this.grab(file);
      if (now === last || Date.now() > end) break;
      last = now;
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

  /** Quits as a person does; what stays of the Cursor this run started is ended by its process. */
  async quit() {
    if (!this.child || this.ended) return "ended by itself";
    await this.ask("run", { command: "workbench.action.quit", wait: false }, 5000).catch(
      () => null,
    );
    const ended = (ms) => Promise.race([this.exited, sleep(ms).then(() => null)]);
    // Cursor asks "Are you sure you want to quit?" in the window that was used last: Enter is Quit.
    let done = await ended(3000);
    for (const id of [null, ...this.windows()]) {
      if (done) break;
      if (id) this.tool("xdotool", ["windowfocus", id]);
      this.tool("xdotool", ["key", "--clearmodifiers", "Return"]);
      done = await ended(id ? 5000 : 15_000);
    }
    if (done) return "with its own Quit command and the answer Quit";
    this.child.kill("SIGTERM");
    if (!(await ended(10_000))) signal(processesOf(this.run), "SIGKILL");
    return "ended with a signal: it did not quit by itself";
  }
}
