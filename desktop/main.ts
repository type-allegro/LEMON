// LEMON's window program (docs/desktop.md chapter 10). This file puts its parts together: what they do
// stands in host/, life/, open/, settings/ and window/.
import { Menu, app, clipboard, dialog, nativeTheme, powerMonitor, shell } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import type { CallId } from "../shared/app.ts";
import type { AppSettings, BridgeEvent } from "../shared/bridge.ts";
import type { LemonMethod } from "../shared/host.ts";
import { currentLanguage, setLanguage, t, tc } from "../ui/l10n/index.ts";
import { outputOf } from "./background.ts";
import { Computers, type AskHost } from "./computers/computers.ts";
import { startReachable, tellReachable } from "./computers/reachable.ts";
import { SignIn } from "./computers/signin.ts";
import { createConnect, type Connect } from "./connect/index.ts";
import { shown } from "./connect/state.ts";
import { EXIT_NO_HOST, HostClient } from "./host/client.ts";
import { HostLink } from "./host/link.ts";
import { hostFileName, installedBinary } from "./host/paths.ts";
import { sayRefusalsWith } from "./host/refusal.ts";
import { workOf, type Ask } from "./host/work.ts";
import { AgentWatch } from "./life/agents.ts";
import { UPDATED, messageOf, readArguments, wishOf, type Called } from "./life/arguments.ts";
import { Closing } from "./life/closing.ts";
import { withoutWindow } from "./life/commands.ts";
import { dataFolder } from "./life/folder.ts";
import { licensesOf } from "./life/licenses.ts";
import { Log, tellCrashes } from "./life/log.ts";
import { Next } from "./life/next.ts";
import { outside } from "./life/outside.ts";
import { givesWay, programOf } from "./life/program.ts";
import { Reminders } from "./life/reminders.ts";
import { Rest, collector } from "./life/rest.ts";
import { inTurn } from "./life/turn.ts";
import { Watch } from "./life/watch.ts";
import { Editors } from "./open/editors.ts";
import { fileToOpen, wouldRun } from "./open/file.ts";
import { mayOpen } from "./open/links.ts";
import { createRemoving } from "./remove/removing.ts";
import { SettingsStore } from "./settings/store.ts";
import { writeJson } from "./settings/write.ts";
import { startAlone } from "./update/start.ts";
import { Updates } from "./update/updates.ts";
import { openBridge, type Doing } from "./window/bridge.ts";
import { Coming } from "./window/coming.ts";
import { Frame } from "./window/frame.ts";
import { lookOf, themeOf } from "./window/look.ts";
import { notify, takeClicks } from "./window/notify.ts";
import { lockContents, lockSession } from "./window/shell.ts";
import { INSTALLED, SOURCES } from "./window/toast.ts";

const started = Date.now();
const asked = readArguments(process.argv.slice(1));
const { root, problem } = dataFolder(asked.to === "open");
/** What removes LEMON from this computer leaves no file behind, so nothing else keeps a log. */
const keepsLog = asked.to === "open" || asked.to === "reachable";
const file = keepsLog && root ? new Log({ root }) : null;
const log = (line: string) => {
  process.stderr.write(`lemonade: ${line}\n`);
  file?.say(line);
};
// Whoever started the program can be gone, and its end of the pipe with it.
process.stderr.on("error", () => undefined);
if (file) {
  tellCrashes(process, log);
  process.on("exit", () => file.end());
}
const windowFolder = join(root, "app");
if (root) {
  // Chromium keeps nothing outside of LEMON's folder. Two windows of one folder find each other here.
  const chromium = join(windowFolder, "chromium");
  app.setPath("userData", chromium);
  app.setPath("sessionData", chromium);
  app.setPath("logs", join(chromium, "logs"));
  app.setPath("crashDumps", join(chromium, "crashes"));
}

const settings = new SettingsStore(join(windowFolder, "settings.json"), log);
const around = outside(process.env);
const makeConnect = () =>
  createConnect({ root, texts: join(app.getAppPath(), "texts"), ...around });

// ---- the look -------------------------------------------------------------------------------

/** Main and the page speak the same language and have the same brightness at once. */
function applyLook(): BridgeEvent {
  const theme = themeOf(settings.current);
  if (nativeTheme.themeSource !== theme) nativeTheme.themeSource = theme;
  const system = {
    language: app.getPreferredSystemLanguages()[0] ?? "",
    dark: nativeTheme.shouldUseDarkColors,
  };
  const { language, dark } = lookOf(settings.current, system);
  if (language !== currentLanguage()) setLanguage(language);
  frame?.setGround(dark);
  return { type: "look", language, dark };
}

// ---- the window and what it is told ---------------------------------------------------------

let frame: Frame | null = null;
let rest: Rest | null = null;
/** The page hears what it is sent. */
let listening = false;
/** Started by the system when the person signed in: no window opens (section 10.9). */
let isAtSignIn = asked.to === "reachable";
/** The project to show, until the page hears it. */
let toShow: BridgeEvent | null = null;
let moving = false;

function send(event: BridgeEvent): void {
  if (listening) frame?.send(event);
}

function show(project: string, call: CallId | null, request: string | null): void {
  const event: BridgeEvent = { type: "show", project, call, request };
  if (listening) send(event);
  else toShow = event;
}

const windowState = (): BridgeEvent => ({
  type: "window",
  maximized: frame?.win.isMaximized() ?? false,
  focused: frame?.focused ?? false,
});

/** The lease says what the person can see: a hook waits for an answer only then. */
function present(): void {
  if (!frame) return;
  const { visible, focused } = frame;
  const presence = { visible: visible || moving, focused, project: settings.current.project };
  link.present(presence);
  computers.present(presence);
}

function onListen(): void {
  if (!frame) return;
  listening = true;
  // A page that was loaded again does not have the question any more.
  if (crashed) closing.stays();
  crashed = false;
  send(applyLook());
  send({ type: "settings", settings: settings.current });
  send({ type: "host", host: link.current });
  send(windowState());
  if (agents.known) send({ type: "agents", agents: agents.known });
  send({ type: "update", update: updates.current });
  send({ type: "computers", ...computers.current });
  send({ type: "reminders", reminders: reminders.current });
  if (toShow) send(toShow);
  toShow = null;
}

/** The host this window came with. */
const bundled =
  process.env.LEMONADE_HOST_BIN ||
  join(
    app.isPackaged ? join(process.resourcesPath, "bin") : join(app.getAppPath(), "target/debug"),
    hostFileName(process.platform),
  );

function openWindow(): void {
  let focused = false;
  frame = new Frame({
    folder: windowFolder,
    host: bundled,
    icon: join(app.getAppPath(), "desktop", "icons", "256.png"),
    setup: !settings.current.setup,
    zoom: settings.current.zoom,
    dark: lookOf(settings.current, { language: "", dark: nativeTheme.shouldUseDarkColors }).dark,
    log,
    onChange() {
      rest?.stir();
      send(windowState());
      present();
      const now = frame?.focused ?? false;
      if (now && !focused) agents.focused();
      focused = now;
    },
    onClose: () => closing.wanted(),
    onCrash() {
      listening = false;
      crashed = true;
    },
    onClosed() {
      frame = null;
      listening = false;
    },
  });
  present();
}
let crashed = false;

// ---- the host and its news ------------------------------------------------------------------

const link = new HostLink({
  root,
  version: app.getVersion(),
  bundled,
  log,
  onState(host) {
    send({ type: "host", host });
    void computers.hostIs(host.state === "ready");
    if (host.state !== "ready") return;
    void computers.look();
    void tellReachable(askHost, settings.current.reachable, log);
  },
  onNews(news, ask) {
    rest?.stir();
    send({ type: "news", seq: news.seq });
    computers.ownNews(news);
    void reminders.look();
    return watch.take(news, ask);
  },
});

const askHost: AskHost = (method, params) => link.call(method, params);

/** The program of the host, which can be another one after an update of LEMON. */
function hostProgram(): string {
  const installed = installedBinary(root, process.platform);
  return existsSync(installed) ? installed : bundled;
}

const computers = new Computers({
  root,
  file: join(windowFolder, "computers.json"),
  binary: hostProgram,
  ask: askHost,
  connect: () => new HostClient({ binary: hostProgram(), root, log, patient: false }),
  pid: process.pid,
  version: app.getVersion(),
  hostname,
  interfaces: networkInterfaces,
  send: (shown) => send({ type: "computers", ...shown }),
  onNews: (computer, seq) => send({ type: "farNews", computer, seq }),
  log,
});

const coming = new Coming({
  come: async (clicked) => (await frame?.come(clicked)) ?? false,
  tell: (call) => watch.refused(call),
  onMoving(now) {
    moving = now;
    present();
  },
});

const agents = new AgentWatch({
  connect: makeConnect(),
  send: (list) => send({ type: "agents", agents: list }),
  log,
});

const watch = new Watch({
  started,
  show,
  forward: (call) => coming.ask(call),
  clicked: () => void coming.clicked(),
  tell: (notice) => notify(notice, (about) => watch.opened(about)),
  focused: () => frame?.focused ?? false,
  settings: () => settings.current.notify,
  called: (tools) => agents.called(tools),
});

/** `Tell me then`. The person asked for it, so it comes whatever the settings say of the others. */
const reminders = new Reminders({
  file: join(windowFolder, "reminders.json"),
  ask: askHost,
  tell: (notice) => void notify(notice, (about) => watch.opened(about)),
  send: (list) => send({ type: "reminders", reminders: list }),
  log,
});

/** The person called, or started the program again. */
function calledBy(call: Called | null): void {
  if (call === null || watch.want(call)) coming.ask(call?.id ?? null);
}

// ---- closing --------------------------------------------------------------------------------

/** For how long the work that was started in the app may take to stop. */
const STOP_MS = 30_000;
const COUNT_MS = 1_000;

const closing = new Closing({
  async running() {
    if (link.current.state !== "ready") return 0;
    const ask: Ask = (method, params) => link.call(method, params, COUNT_MS);
    return workOf(ask).catch(() => 0);
  },
  ask: (running, unsaved) => send({ type: "closing", running, unsaved }),
  close: () => frame?.win.close(),
});
// What was typed goes with its page, so a page that is loaded anew starts with none.
app.on("web-contents-created", (_event, contents) => {
  contents.on("did-navigate", () => closing.unsaved(0));
});

let leaving: "no" | "now" | "done" = "no";
const next = new Next();

/** Ends the program without a question. */
function leave(): void {
  closing.over();
  app.quit();
}

function onQuit(event: Electron.Event): void {
  if (leaving === "done") return;
  event.preventDefault();
  if (leaving === "now") return;
  // On macOS the person ends the program with Cmd+Q, which is one way to close the window.
  if (process.platform === "darwin" && frame && !closing.isOver) return frame.win.close();
  closing.over();
  leaving = "now";
  agents.end();
  updates.end();
  reminders.end();
  void Promise.all([link.close(), computers.end()]).finally(() => {
    leaving = "done";
    app.quit();
  });
}

// ---- this program ---------------------------------------------------------------------------

const own = {
  packaged: app.isPackaged,
  execPath: process.execPath,
  platform: process.platform,
  home: homedir(),
  env: process.env,
};

/** What starts this LEMON again. */
const ownProgram = () =>
  programOf({
    ...own,
    appPath: app.getAppPath(),
    noSandbox: app.commandLine.hasSwitch("no-sandbox"),
  });

const signIn = new SignIn({ own, program: ownProgram().program, list: app, log });

/** Takes LEMON out of what it wrote outside of its folder. */
async function disconnectAll(): ReturnType<Connect["disconnectAll"]> {
  await signIn.agree(false);
  return makeConnect().disconnectAll();
}

// ---- a newer version, and removing ----------------------------------------------------------

/** For how long the host may take to stop: its agents end first. */
const HOST_STOP_MS = 20_000;

/** What both need of this program, and how it ends for them. */
const ownWay = {
  own,
  /** Counted as for the question of a window that closes. */
  async works() {
    if (link.current.state !== "ready") return false;
    const ask: Ask = (method, params) => link.call(method, params, COUNT_MS);
    return (await workOf(ask).catch(() => 0)) > 0;
  },
  start: startAlone,
  quit() {
    // The program that was started does what comes next.
    next.never();
    leave();
  },
  log,
};

const updates = new Updates({
  ...ownWay,
  arch: process.arch,
  version: app.getVersion(),
  folder: join(windowFolder, "update"),
  holdsText: () => closing.hasUnsaved,
  // As for the agents: a test looks at nothing outside of this computer.
  fetch: process.env.LEMON_EXTERNAL_PROVIDERS === "off" ? null : fetch,
  run: (program, args) => outputOf(program, args, {}),
  looks: () => settings.current.updates,
  send: (update) => send({ type: "update", update }),
  open: (page) => shell.openExternal(page),
});

const removing = createRemoving({
  ...ownWay,
  root,
  agents: () => agents.look(),
  disconnect: disconnectAll,
  async stopHost() {
    // The link would start the host again, and a client uses the data folder.
    await Promise.all([link.close(), computers.end()]);
    const stop = outputOf(bundled, ["stop", "--root", root], { timeout: HOST_STOP_MS });
    return stop.then(
      () => true,
      (error: { code?: unknown }) => error.code === EXIT_NO_HOST,
    );
  },
  trash: (path) => shell.trashItem(path),
  tell: (what) => dialog.showErrorBox("LEMON", tc(what)),
});

// ---- the actions of the page ----------------------------------------------------------------

const editors = new Editors({
  env: around.env,
  home: homedir(),
  platform: process.platform,
  usual: around.usual,
});

async function change(wanted: Partial<AppSettings>): Promise<AppSettings> {
  const { reachable } = wanted;
  const isOther = reachable !== undefined && reachable !== settings.current.reachable;
  // The setting says what is so: without the entry it stays as it was.
  if (isOther) await signIn.set(reachable);
  const before = settings.current;
  const now = settings.change(wanted);
  if (now.zoom !== before.zoom) frame?.setZoom(now.zoom);
  if (now.setup && !before.setup) frame?.endSetup();
  send(applyLook());
  send({ type: "settings", settings: now });
  present();
  if (isOther) void tellReachable(askHost, now.reachable, log);
  return now;
}

/** Opens a path with the system's own program for it. */
async function openPath(path: string): Promise<null> {
  if (await shell.openPath(path)) throw new Error(t("app.open.failed", { path }));
  return null;
}

/** Making the text takes a moment in a checkout, so it is made once. */
let licenses: Promise<string> | null = null;

/** Repairs the settings files of the agents (docs/inside.md section 10). */
const repairs = makeConnect();

const doing: Doing = {
  minimize: () => (frame?.win.minimize(), null),
  maximize: () => (frame?.win.isMaximized() ? frame.win.unmaximize() : frame?.win.maximize(), null),
  async close({ stop }) {
    if (stop) {
      closing.heard();
      await link.call("app.stop", { change: `close-${Date.now()}` }, STOP_MS);
      closing.over();
    }
    frame?.win.close();
    return null;
  },
  unsaved: ({ files }) => (closing.unsaved(files), null),
  stay: () => (closing.stays(), null),
  start: async () => (await link.start(), null),
  olderHost: () => link.older(),
  endHost: () => link.endOlder(),
  settings: ({ change: wanted }) => change(wanted),
  agents: () => agents.look(),
  connect: ({ agents: tools }) => agents.connect(tools),
  disconnect: ({ agents: tools }) => agents.disconnect(tools),
  async writable({ agent, path }) {
    await repairs.writable(agent, path);
    return agents.connect([agent]);
  },
  agentFile: ({ agent, path }) => repairs.read(agent, path),
  agentFileSave: ({ agent, path, text, was }) => repairs.save(agent, path, text, was),
  signIn: async ({ agent }) => (await agents.signIn(agent), null),
  async install({ agent }) {
    const page = agents.installPage(agent);
    if (mayOpen(page)) await shell.openExternal(page);
    return null;
  },
  editors: () => editors.list(),
  async edit({ do: _do, line, ...wanted }) {
    const ask: Ask = (method, params) => link.call(method, params);
    const file = await fileToOpen(ask, wanted);
    const { editor } = settings.current;
    if (editor !== null && (await editors.open(editor, file, line))) return null;
    if (!(await wouldRun(file, process.platform))) return openPath(file);
    shell.showItemInFolder(file);
    return null;
  },
  copy: ({ text }) => (clipboard.writeText(text), null),
  async folder() {
    if (!frame) return null;
    const { filePaths } = await dialog.showOpenDialog(frame.win, {
      properties: ["openDirectory", "createDirectory"],
    });
    const [chosen] = filePaths;
    if (chosen === undefined) return null;
    const change = `open-${Date.now()}`;
    return (await link.call("app.open", { root: chosen, change })).project;
  },
  data: () => openPath(root),
  async about() {
    const { isPackaged: packaged } = app;
    licenses ??= licensesOf({ packaged, execPath: process.execPath, appPath: app.getAppPath() });
    return {
      version: app.getVersion(),
      licenses: await licenses,
      sandbox: !app.commandLine.hasSwitch("no-sandbox"),
      folder: shown(root, homedir()),
    };
  },
  update: (action) => (closing.refuseOverText(action), updates.act(action.what)),
  removal: () => removing.look(),
  remove: (action) => (closing.refuseOverText(action), removing.remove(action.records)),
  pairOffer: ({ replace }) => computers.offer(replace),
  pairCancel: () => computers.cancel(),
  pairJoin: ({ do: _do, ...wanted }) => computers.join(wanted),
  pairRemove: ({ ref }) => computers.remove(ref),
  remind: async ({ call, at }) => (await reminders.set(call, at), null),
};

// ---- life -----------------------------------------------------------------------------------

/**
 * Writes which program starts this window again: a hook starts it when no window is open. False when a
 * newer LEMON is installed here too, which keeps the calls.
 */
function announce(): boolean {
  const program = ownProgram();
  const version = app.getVersion();
  const file = join(root, "app.json");
  try {
    if (
      existsSync(file) &&
      givesWay(readFileSync(file, "utf8"), { ...program, version }, existsSync)
    )
      return false;
    writeJson(file, { v: 1, ...program, version, at: Date.now() });
  } catch (error) {
    log(`app.json could not be written: ${String(error)}`);
  }
  return true;
}

/** The start at sign-in: the host runs from here on, and this program ends. */
async function runAtSignIn(): Promise<void> {
  app.dock?.hide();
  await signIn.agree(true);
  // The link of the window connects to the paired computers too.
  const alone = new HostLink({
    root,
    version: app.getVersion(),
    bundled,
    log,
    onState: () => undefined,
    onNews: () => undefined,
  });
  await startReachable(alone, log).catch((error: unknown) => log(String(error)));
  leave();
}

async function run(): Promise<void> {
  await app.whenReady();
  // macOS gives a program that it starts at sign-in no words, and says so only now.
  if (process.platform === "darwin" && asked.to === "open")
    isAtSignIn = settings.current.reachable && app.getLoginItemSettings().wasOpenedAtLogin;
  if (isAtSignIn && problem === null) return runAtSignIn();
  applyLook();
  sayRefusalsWith(tc);
  if (problem !== null) {
    log(problem);
    dialog.showErrorBox("LEMON", t("app.folder.failed", { folder: root || "LEMONADE_ROOT" }));
    app.exit(1);
    return;
  }
  lockSession();
  const isNewest = announce();
  openBridge({
    window: () => frame?.win ?? null,
    onListen,
    onHeard: () => closing.heard(),
    ask(method: LemonMethod, params, computer) {
      rest?.stir();
      return computer === null
        ? link.call(method, params)
        : computers.call(computer, method, { ...params });
    },
    doing,
  });
  openWindow();
  rest = new Rest(collector());
  if (process.platform === "win32") takeClicks((about) => watch.opened(about));
  if (asked.call) calledBy(asked.call);
  nativeTheme.on("updated", () => send(applyLook()));
  // The computer goes down: nobody can answer a question any more, and nothing starts again. Windows
  // tells it the window, also when the person logs out.
  powerMonitor.on("shutdown", () => {
    next.never();
    if (process.platform === "darwin") leave();
  });
  if (process.platform === "win32") frame?.win.on("session-end", () => next.never());
  void agents.start(isNewest);
  void signIn.agree(settings.current.reachable);
  reminders.start();
  await link.start();
  await updates.start(process.argv.includes(UPDATED));
}

/** What Windows knows this program by. */
function nameForWindows(): void {
  if (!app.isPackaged) app.setName(SOURCES.name);
  const { id, activator } = app.isPackaged ? INSTALLED : SOURCES;
  app.setAppUserModelId(id);
  app.setToastActivatorCLSID(activator);
}

function openProgram(): void {
  // A folder that a program stands in cannot be removed on Windows, and nobody chose this one.
  try {
    process.chdir(homedir());
  } catch (error) {
    log(`The home folder is not there: ${String(error)}`);
  }
  lockContents();
  // Without a menu macOS has no Cmd+C and no Cmd+Q; the others need none.
  const menu =
    process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
      : null;
  Menu.setApplicationMenu(menu);
  if (process.platform === "win32") nameForWindows();
  const isOnly = () => app.requestSingleInstanceLock(messageOf(asked));
  if (problem === null && !inTurn(root, isOnly, { log })) return app.exit(0);
  app.on("second-instance", (_event, _words, _folder, sent) => {
    const wish = wishOf(sent);
    if (wish.do === "quit") {
      next.forget();
      leave();
    } else if (wish.do === "show") {
      // A program without a window ends in a moment, and the next one shows it.
      if (leaving === "no" && !isAtSignIn) calledBy(wish.call);
      else next.wants(wish.call);
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.on("quit", () => {
    const args = next.words(process.argv.slice(1));
    if (args) app.relaunch({ args });
  });
  if (problem === null) app.on("before-quit", onQuit);
  // The signal is the word of the system. A Mac would take it for Cmd+Q, which asks while work runs.
  // Electron sets its own handler after it has read this script: a listener from before is not heard.
  if (process.platform === "darwin") void app.whenReady().then(() => process.on("SIGTERM", leave));
  void run();
}

if (asked.to === "open") openProgram();
else if (asked.to === "reachable") {
  // The entry can be older than the setting, and the folder of the settings can be gone.
  if (problem === null && settings.current.reachable) openProgram();
  else {
    await signIn.agree(false);
    app.exit(0);
  }
} else {
  setLanguage(
    lookOf(settings.current, {
      language: app.getPreferredSystemLanguages()[0] ?? "",
      dark: false,
    }).language,
  );
  // Waited for here: Chromium starts when this file has run, and these need none of it.
  app.exit(
    await withoutWindow(asked.to, { root, problem }, () => ({ ...makeConnect(), disconnectAll })),
  );
}
