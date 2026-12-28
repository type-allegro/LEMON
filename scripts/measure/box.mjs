// The folders one row of the table works in, and the packaged window in them. A box holds the data
// folder, a home folder and a temporary folder, so nothing of the person who sits at this computer
// is read or changed: not their LEMON, not the settings of their agents. What the row started is
// found by the port of its window and by the name of the box, never by the name of a program.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client, scratch } from "../../tests/host.mjs";
import { below, end, isRunning } from "../../tests/win/processes.mjs";
import { waitFor } from "./env.mjs";
import { joinPage } from "./page.mjs";
import { listProcessesAsync, withNeedle } from "./processes.mjs";

const windows = process.platform === "win32";
const linux = process.platform === "linux";
/** The longest path of a socket, without its last zero: 104 bytes on macOS, 108 on Linux. */
const SOCKET = linux ? 107 : 103;

/** A port of this computer that nobody listens on. */
async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

export class Box {
  /** `pack`: the package that is measured, as package.mjs found it. */
  constructor(pack, label = "measure") {
    this.pack = pack;
    this.dir = scratch(label);
    this.root = join(this.dir, "data");
    // A host of Windows takes only a data folder below the home folder.
    this.home = windows ? this.dir : join(this.dir, "home");
    this.temp = join(this.dir, "tmp");
    /** The host as the window installs it: every hook of an agent starts this file. */
    this.host = join(this.root, "bin", basename(pack.host));
    this.window = null;
    for (const folder of [this.home, this.temp, join(this.root, "bin")])
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    // With its time: the window takes it for the build it comes with (docs/desktop.md section 3.3).
    cpSync(pack.host, this.host, { preserveTimestamps: true });
    writeFileSync(join(this.root, "bin", "version"), pack.about.version + "\n");
  }

  /** What the window, the host and the hooks see of this computer. */
  get env() {
    const env = { ...process.env, LANGUAGE: "en", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
    for (const name of Object.keys(env))
      if (/^(ELECTRON_|NODE_|LEMONADE_|LEMON_|CLAUDE|CODEX|CURSOR|ORCA)/i.test(name))
        delete env[name];
    if (linux) {
      // The window stands on the X server that xvfb-run or the desktop gives, in every row the same,
      // and no notification reaches the desktop of the person.
      delete env.WAYLAND_DISPLAY;
      env.XDG_SESSION_TYPE = "x11";
      env.DBUS_SESSION_BUS_ADDRESS = "disabled:";
    }
    return {
      ...env,
      ...(windows
        ? {
            USERPROFILE: this.home,
            APPDATA: join(this.home, "AppData", "Roaming"),
            LOCALAPPDATA: join(this.home, "AppData", "Local"),
            ...{ TEMP: this.temp, TMP: this.temp },
          }
        : {
            HOME: this.home,
            XDG_CONFIG_HOME: join(this.home, ".config"),
            XDG_CACHE_HOME: join(this.home, ".cache"),
            XDG_DATA_HOME: join(this.home, ".local", "share"),
            TMPDIR: this.temp,
          }),
      LEMONADE_ROOT: this.root,
      // Work that is started in the app would call a model. Nothing here starts any.
      LEMON_EXTERNAL_PROVIDERS: "off",
    };
  }

  /** What the window kept from the time before: the first setup is over. */
  settings(more = {}) {
    mkdirSync(join(this.root, "app"), { recursive: true, mode: 0o700 });
    const text = JSON.stringify({ setup: true, language: "en", ...more });
    writeFileSync(join(this.root, "app", "settings.json"), text);
  }

  /**
   * Starts the host without the window, as the window starts it, with a connection that beats like
   * the window's own. For what never touches the screen, such as the time of a hook.
   */
  async serve() {
    const args = ["serve", "--root", this.root, "--window", "on"];
    const child = spawn(this.host, args, { env: this.env, stdio: "ignore", windowsHide: true });
    child.once("error", () => {});
    const client = await waitFor(
      async () => {
        const one = new Client(this.root);
        const answers = await one.rpc("hello").catch(() => null);
        if (!answers) await one.close();
        return answers && one;
      },
      { label: "the host to answer" },
    );
    const { version } = this.pack.about;
    await client.rpc("app.attach", { pid: process.pid, version, visible: true });
    const beat = () => client.rpc("app.beat", { visible: true, focused: true, project: null });
    await beat();
    const beats = setInterval(() => void beat().catch(() => {}), 1000);
    this.stopServing = async () => {
      clearInterval(beats);
      this.stopServing = null;
      await client.close();
    };
    return client;
  }
  stopServing = null;

  /**
   * Chromium ends at once, and says so only on its standard error, when the socket that keeps it to
   * one window has no place in the folder for temporary files.
   */
  mustFit() {
    if (!windows && join(this.temp, "scoped_dirXXXXXX", "SingletonSocket").length > SOCKET)
      throw new Error(
        "The path " +
          this.temp +
          " is too long for Chromium. Set LEMON_TEST_TEMP to a shorter folder.",
      );
  }

  /** Starts the window as the person does, and waits until it shows what its host says. */
  async open() {
    this.mustFit();
    const port = await freePort();
    const child = spawn(this.pack.program, ["--remote-debugging-port=" + port], {
      ...{ env: this.env, cwd: this.home, stdio: "ignore", windowsHide: true },
    });
    child.once("error", () => {});
    await this.join(port);
    await this.window.page.evaluate(() =>
      measure.seen(() => !!document.querySelector('.window[data-host="ready"] .app-screen > *')),
    );
    return this.window.page;
  }

  /** Shows Lite or Pro, with the switch of the title bar. */
  async mode(mode) {
    await this.window.page.evaluate(
      async (at) => {
        const choice = document.querySelectorAll(".ui-title .ui-segmented input")[at];
        if (!choice.checked) choice.click();
        await measure.seen(() => choice.checked || !choice.isConnected);
      },
      mode === "pro" ? 1 : 0,
    );
  }

  /** Presses the slider of the timeline at `part` of its way. */
  async zoomTimeline(part) {
    const { page } = this.window;
    const at = await page.evaluate((part) => {
      const { left, top, width, height } = document
        .querySelector(".timeline-slider")
        .getBoundingClientRect();
      return { x: left + width * part, y: top + height / 2 };
    }, part);
    await this.click(at);
  }

  /** Presses the mouse at a place of the window and lets it go. */
  async click(at) {
    for (const type of ["mousePressed", "mouseReleased"])
      await this.window.page.send("Input.dispatchMouseEvent", {
        ...{ type, ...at, button: "left", clickCount: 1 },
      });
  }

  /** Presses a key on an element. */
  async press(key, selector) {
    const { page } = this.window;
    await page.evaluate((selector) => document.querySelector(selector).focus(), selector);
    for (const type of ["keyDown", "keyUp"])
      await page.send("Input.dispatchKeyEvent", { type, key, code: key });
  }

  /** Meets the window whose tools listen on `port`. */
  async join(port, options) {
    const page = await joinPage(port, options);
    this.window = { port, page };
    return page;
  }

  /**
   * Lets the next hook start the window with a port of its own: `app.json` names the program with its
   * arguments (docs/desktop.md section 5.6), and the window writes it anew at each start.
   */
  async nextPort() {
    const file = join(this.root, "app.json");
    const app = JSON.parse(readFileSync(file, "utf8"));
    const port = await freePort();
    writeFileSync(file, JSON.stringify({ ...app, args: ["--remote-debugging-port=" + port] }));
    return port;
  }

  /** The processes of the window and its host, as listProcessesAsync has them, the main process first. */
  async processes() {
    const list = await listProcessesAsync();
    const main = this.window
      ? withNeedle("--remote-debugging-port=" + this.window.port, list).filter(
          ({ command }) => !/--type=|\/bin\/sh |unshare/.test(command),
        )
      : [];
    const own = new Set(await below(main.map(({ process }) => process)));
    for (const { process } of withNeedle(this.dir, list)) own.add(process);
    const found = list.filter(({ process }) => own.has(process));
    return found.sort((a, b) => Number(main.includes(b)) - Number(main.includes(a)));
  }

  /** A connection to the host, as the window has one. */
  async client() {
    const client = new Client(this.root);
    await client.rpc("hello");
    return client;
  }

  /** Closes the window as the person does, and ends its host. */
  async close() {
    const all = await this.processes();
    await this.stopServing?.();
    if (this.window) {
      const { page } = this.window;
      await page.evaluate(() => void window.lemonade.act({ do: "close" })).catch(() => {});
      page.close();
      this.window = null;
    }
    const serves = all.filter(({ command }) => command.includes(" serve "));
    const others = all.filter((one) => !serves.includes(one));
    const gone = (list) => async () =>
      !(await Promise.all(list.map(({ process }) => isRunning(process)))).includes(true);
    await waitFor(gone(others), { timeout: 15_000, label: "the window to end" }).catch(() => {});
    if (serves.length > 0) {
      const client = new Client(this.root);
      await client.rpc("shutdown").catch(() => {});
      await client.close().catch(() => {});
      await waitFor(gone(serves), { timeout: 5_000, label: "the host to end" }).catch(() => {});
    }
    // Whatever did not end by itself must not stay on this computer.
    const ended = await Promise.all(all.map(({ process }) => end(process)));
    return ended.filter(Boolean).length;
  }

  async dispose() {
    await this.close();
    for (const { process } of withNeedle(this.dir, await listProcessesAsync())) await end(process);
    await delay(100);
    if (existsSync(this.dir))
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  }
}

/** Runs `body` with a box and takes everything of it away again. */
export async function withBox(pack, body, label) {
  const box = new Box(pack, label);
  try {
    return await body(box);
  } finally {
    await box.dispose();
  }
}
