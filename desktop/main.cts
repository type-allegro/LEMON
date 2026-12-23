// LEMON desktop shell: one frameless window, the local host and a three-member bridge.
import { app, BrowserWindow, ipcMain, Menu, screen, session } from "electron";
import type { DownloadItem, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import {
  accessSync,
  appendFileSync,
  constants,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HostError, HostLink, startHost } from "./host.cjs";
import { createHosts, type Hosts } from "./hosts.cjs";
import type { BridgeReply, ClientErrorKind } from "./shapes.cjs";

const MIN_WIDTH = 880;
const MIN_HEIGHT = 560;
const ACTIONS: ReadonlySet<string> = new Set(["minimize", "maximize", "close"]);

const uiFolder = resolve(__dirname, "..", "ui");
const pageFile = join(uiFolder, "index.html");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The folder LEMON uses when LEMON_DATA_DIR is not set: Electron's own default (the application
 * data folder and the app name, so $XDG_CONFIG_HOME/LEMON or ~/.config/LEMON on Linux and
 * %APPDATA%\LEMON on Windows). Asking for "userData" would make the folder, and fail with an
 * uncaught error when it cannot be made. "appData" makes nothing and answers in any case.
 */
function defaultDataFolder(): string {
  let base: string;
  try {
    base = app.getPath("appData");
  } catch {
    base =
      process.platform === "win32"
        ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
        : process.platform === "darwin"
          ? join(homedir(), "Library", "Application Support")
          : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  }
  return join(base, app.name);
}

// The data folder comes first: Chromium keeps its own files there too.
const dataFolder = process.env.LEMON_DATA_DIR
  ? resolve(process.env.LEMON_DATA_DIR)
  : defaultDataFolder();

/** The one sentence that says why LEMON cannot start, or null. Nothing else runs when it is set. */
let startProblem: string | null = null;
// The folder is made and checked before Electron is asked for any path inside it: "userData"
// and the paths below it are made on the first question, and the question throws when they
// cannot be made. The folder is made here the way Chromium makes it (mode 0700).
try {
  mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
  accessSync(dataFolder, constants.R_OK | constants.W_OK);
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  startProblem = `The data folder cannot be created or written: ${dataFolder}${code ? ` (${code})` : ""}.`;
  process.stderr.write(startProblem + "\n");
}
if (process.env.LEMON_DATA_DIR || startProblem) {
  // Chromium's files go into the data folder in any case. When the folder cannot be made or
  // written, Chromium cannot write there either, so showing the message leaves nothing behind.
  // The message window needs no other place: no lock, no host, no file of its own.
  app.setPath("userData", dataFolder);
  app.setPath("sessionData", dataFolder);
  app.setPath("cache", join(dataFolder, "cache"));
  app.setPath("logs", join(dataFolder, "logs"));
  app.setPath("crashDumps", join(dataFolder, "crashes"));
}

function hostBinary(): string {
  if (process.env.LEMON_HOST_BIN) return process.env.LEMON_HOST_BIN;
  const name = process.platform === "win32" ? "lemon-host.exe" : "lemon-host";
  if (app.isPackaged) return join(process.resourcesPath, "bin", name);
  return join(app.getAppPath(), "target", "debug", name);
}

function bridgeInfo() {
  return {
    platform: process.platform,
    version: app.getVersion(),
    osSandbox: (process.env.LEMON_OS_SANDBOX ?? "").trim().toLowerCase() !== "off",
  };
}

// ---- window bounds -------------------------------------------------------------------------

interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}
const boundsFile = join(dataFolder, "window.json");

function readBounds(): Bounds | null {
  try {
    const saved: unknown = JSON.parse(readFileSync(boundsFile, "utf8"));
    if (!isRecord(saved)) return null;
    const { x, y, width, height, maximized } = saved;
    if (typeof width !== "number" || typeof height !== "number") return null;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    const bounds: Bounds = {
      width: Math.max(MIN_WIDTH, Math.round(width)),
      height: Math.max(MIN_HEIGHT, Math.round(height)),
      maximized: maximized === true,
    };
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x + y)) {
      const visible = screen.getAllDisplays().some((d) => {
        const area = d.workArea;
        return (
          x < area.x + area.width - 64 &&
          x + bounds.width > area.x + 64 &&
          y >= area.y - 8 &&
          y < area.y + area.height - 64
        );
      });
      if (visible) {
        bounds.x = Math.round(x);
        bounds.y = Math.round(y);
      }
    }
    return bounds;
  } catch {
    return null;
  }
}

function writeBounds(win: BrowserWindow): void {
  if (win.isDestroyed() || startProblem) return;
  try {
    const { x, y, width, height } = win.getNormalBounds();
    const temporary = boundsFile + ".tmp";
    writeFileSync(temporary, JSON.stringify({ x, y, width, height, maximized: win.isMaximized() }));
    renameSync(temporary, boundsFile);
  } catch {
    // Remembering bounds is a convenience. It must never stop the app.
  }
}

// ---- window ---------------------------------------------------------------------------------

let win: BrowserWindow | null = null;
let link: HostLink | null = null;
let hosts: Hosts | null = null;
let starting: Promise<void> | null = null;
let errorShown = false;

function createWindow(): BrowserWindow {
  const saved = readBounds();
  const created = new BrowserWindow({
    width: saved?.width ?? 1280,
    height: saved?.height ?? 800,
    ...(saved?.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    backgroundColor: "#14161a",
    title: "LEMON",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      navigateOnDragDrop: false,
    },
  });
  created.removeMenu();
  if (saved?.maximized) created.maximize();
  let timer: NodeJS.Timeout | undefined;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => writeBounds(created), 500);
  };
  created.on("resize", later);
  created.on("move", later);
  created.on("close", () => {
    clearTimeout(timer);
    writeBounds(created);
  });
  created.webContents.on("before-input-event", (_event, input) => {
    if (errorShown && input.type === "keyDown" && input.key === "Escape") created.close();
  });
  return created;
}

function errorPage(reason: string): string {
  const text = reason.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
  const html =
    '<!doctype html><meta charset="utf-8"><title>LEMON</title>' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
    "<style>html{height:100%;background:#14161a;color:#e8eaed;font:14px system-ui,sans-serif}" +
    "body{margin:0;height:100%;display:grid;place-items:center;-webkit-app-region:drag}" +
    "main{max-width:34em;padding:2em}h1{font-size:18px;margin:0 0 .6em}p{margin:.4em 0;color:#b4b9c2}</style>" +
    "<main><h1>LEMON could not start</h1><p>" +
    text +
    "</p><p>Press Escape to close this window.</p></main>";
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}

async function open(window: BrowserWindow, host: HostLink): Promise<void> {
  try {
    await startHost(host);
  } catch (error) {
    if (window.isDestroyed()) return;
    errorShown = true;
    const reason = error instanceof Error ? error.message : "The LEMON host did not start.";
    await window.loadURL(errorPage(reason)).catch(() => undefined);
    return;
  }
  if (window.isDestroyed()) return;
  // The manager connects as soon as it exists, so it is made once the local host answers.
  hosts = createHosts({
    binary: host.binary,
    root: host.root,
    file: join(dataFolder, "remote.json"),
    startLocal: () => startHost(host),
  });
  await window.loadFile(pageFile).catch(() => undefined);
}

// ---- the bridge -----------------------------------------------------------------------------

/** Only the main frame of our own window, showing our own page, may talk to the host. */
function trusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== win.webContents.mainFrame) return false;
  try {
    return fileURLToPath(new URL(frame.url)) === pageFile;
  } catch {
    return false;
  }
}

const refuse = (kind: ClientErrorKind, message: string): BridgeReply => ({
  ok: false,
  error: { kind, message },
});

ipcMain.on("lemon:info", (event) => {
  event.returnValue = bridgeInfo();
});

// Every call goes to the connection manager of docs/remote.md section 4. It checks the method, the
// params and the options, picks the host, and answers with a reply. It never throws.
ipcMain.handle(
  "lemon:call",
  async (event, method: unknown, params: unknown, options: unknown): Promise<BridgeReply> => {
    if (!trusted(event)) return refuse("unsupported", "This page may not use the host.");
    if (!hosts) return refuse("internal", "The host is not connected.");
    return hosts.call(method, params, options);
  },
);

ipcMain.on("lemon:window", (event, action: unknown) => {
  if (!trusted(event) || typeof action !== "string" || !ACTIONS.has(action) || !win) return;
  if (action === "minimize") win.minimize();
  else if (action === "maximize") win.isMaximized() ? win.unmaximize() : win.maximize();
  else win.close();
});

// ---- isolation ------------------------------------------------------------------------------

function insideUi(url: string): boolean {
  try {
    const path = fileURLToPath(url);
    const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
    return norm(path).startsWith(norm(uiFolder) + sep) || norm(path) === norm(uiFolder);
  } catch {
    return false;
  }
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

// A new session sets the spell checker up for the system language: it makes the Dictionaries
// folder and downloads the dictionary from a Google address (the network process connects to
// port 443). The window needs no spell checking. Without languages nothing is downloaded, and
// the empty folder is removed again. webPreferences.spellcheck alone does neither.
app.on("session-created", (created) => {
  created.setSpellCheckerEnabled(false);
  created.setSpellCheckerLanguages([]);
  if (!startProblem) dropDictionaries(Date.now() + DICTIONARIES_MS);
  created.on("will-download", (_event, item) => titleSaveDialog(item));
});

/**
 * For how long the empty Dictionaries folder is looked for. Chromium makes it on a thread of its own,
 * on a busy computer only after it told of the session.
 */
const DICTIONARIES_MS = 30_000;

function dropDictionaries(until: number): void {
  try {
    rmSync(join(app.getPath("userData"), "Dictionaries"), { recursive: true, force: true });
  } catch {
    // Chromium has it open right now: the next look removes it.
  }
  if (Date.now() < until) setTimeout(() => dropDictionaries(until), 500);
}

const SAVE_DIALOG_TITLE = "Export Blueprint";

/**
 * File, Export Blueprint hands the page's text to the user as a download of a blob. The Save
 * dialog of a download is titled with the URL of the blob (blob:file:///<uuid>) unless it gets
 * options of its own. Only the title is set: the suggested file name and the saved bytes are the
 * page's and stay as they are. When a test asks by LEMON_TEST_SAVE_DIALOG_LOG, the item's options
 * are written to that file as one JSON line and the download ends, so that no native dialog opens.
 */
function titleSaveDialog(item: DownloadItem): void {
  const options = { title: SAVE_DIALOG_TITLE };
  item.setSaveDialogOptions(options);
  const log = process.env.LEMON_TEST_SAVE_DIALOG_LOG;
  if (!log) return;
  appendFileSync(log, JSON.stringify({ ...options, filename: item.getFilename() }) + "\n");
  item.cancel();
}

function lockDownSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "ftp://*/*"] },
    (_details, callback) => callback({ cancel: true }),
  );
  ses.webRequest.onBeforeRequest({ urls: ["file://*/*"] }, (details, callback) =>
    callback({ cancel: !insideUi(details.url) }),
  );
}

// ---- life cycle -----------------------------------------------------------------------------

let leaving: "no" | "busy" | "done" = "no";

/**
 * True only when the host says it has no runs. A host that answers that it does not know
 * host.status has no run support yet, so it has none. A host that cannot be reached, or fails in
 * any other way, is left alone.
 */
async function idle(host: HostLink): Promise<boolean> {
  try {
    const status = await host.call("host.status", {}, 5000);
    return isRecord(status) && status.activeRuns === 0;
  } catch (error) {
    return (
      error instanceof HostError &&
      error.answered &&
      (error.kind === "unsupported" || error.message === "Unsupported command")
    );
  }
}

/** Last window gone: stop an idle host, leave one that has runs. */
async function release(host: HostLink): Promise<void> {
  await starting?.catch(() => undefined);
  // First the connection manager: it would start the local host again when its child ends.
  await hosts?.close().catch(() => undefined);
  hosts = null;
  host.abandon();
  try {
    if (await idle(host)) {
      await host.call("shutdown", {}, 5000);
      await host.waitUntilGone(5000);
    }
  } catch {
    // A host that does not answer shutdown is left alone.
  }
  await host.close();
}

// The message needs no lock: it has no data folder to protect, and it cannot write the lock file.
if (!startProblem && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  Menu.setApplicationMenu(null);
  app.on("second-instance", () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on("window-all-closed", () => {
    // A closed message ends the app with a code that says LEMON did not run.
    if (startProblem) app.exit(1);
    else app.quit();
  });
  app.on("before-quit", (event) => {
    if (leaving === "done" || !link) return;
    event.preventDefault();
    if (leaving === "busy") return;
    leaving = "busy";
    void release(link).finally(() => {
      leaving = "done";
      app.quit();
    });
  });
  void app.whenReady().then(() => {
    lockDownSession();
    const window = createWindow();
    win = window;
    window.on("closed", () => {
      if (win === window) win = null;
    });
    if (startProblem) {
      // No host is started and no file of the data folder is read or written.
      errorShown = true;
      void window.loadURL(errorPage(startProblem)).catch(() => undefined);
      return;
    }
    const host = new HostLink(hostBinary(), join(dataFolder, "host"));
    link = host;
    starting = open(window, host);
  });
}
