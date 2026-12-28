// The one window (docs/desktop.md section 10.3): its size and place, its look, how it comes forward,
// and its page that is loaded again when it crashed.
import { BrowserWindow, app, screen } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BridgeEvent } from "../../shared/bridge.ts";
import { Reloads } from "../life/reloads.ts";
import { readJson, writeJson } from "../settings/write.ts";
import { LEAST, SETUP, middleOf, openingBounds, type Area, type Opening } from "./bounds.ts";
import { SETTLED_MS, comeForward, systemOf } from "./forward.ts";
import { toFront } from "./front.ts";
import { groundOf } from "./look.ts";
import { PRELOAD, showPage } from "./shell.ts";

export interface FrameOptions {
  /** `<root>/app`, where the size and the place are kept. */
  folder: string;
  /** The host program this window came with. */
  host: string;
  icon: string;
  /** The first setup is not over: the window has a size of its own, which is not kept. */
  setup: boolean;
  zoom: number;
  dark: boolean;
  log: (line: string) => void;
  /** It got or lost the focus, was minimized, hidden, or came back. */
  onChange: () => void;
  /** The person closes it. False keeps it open. */
  onClose: () => boolean;
  /** Its page is gone and is loaded again. */
  onCrash: () => void;
  onClosed: () => void;
}

const SAVE_AFTER_MS = 500;
/** A page that does not draw keeps no window away for longer. */
const SHOW_MS = 5_000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The areas of the screens without task bars, the main one first. */
function screens(): Area[] {
  const main = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter(({ id }) => id !== main.id);
  return [main, ...others].map(({ workArea }) => workArea);
}

export class Frame {
  readonly win: BrowserWindow;
  private readonly options: FrameOptions;
  private readonly file: string;
  private readonly reloads = new Reloads();
  private readonly shown: Promise<void>;
  /** From its making until it had the time to get the focus. */
  private fresh = true;
  /** Windows refused the foreground. The window can believe that it has the focus all the same. */
  private refused = false;
  private setup: boolean;
  private zoom: number;
  private saving: NodeJS.Timeout | undefined;

  constructor(options: FrameOptions) {
    this.options = options;
    this.file = join(options.folder, "window.json");
    this.setup = options.setup;
    this.zoom = options.zoom;
    const { maximized, ...bounds } = this.opening();
    this.win = new BrowserWindow({
      ...bounds,
      minWidth: LEAST.width,
      minHeight: LEAST.height,
      show: false,
      frame: false,
      title: "LEMON",
      backgroundColor: groundOf(options.dark),
      ...(existsSync(options.icon) ? { icon: options.icon } : {}),
      webPreferences: {
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        navigateOnDragDrop: false,
        zoomFactor: options.zoom,
      },
    });
    this.win.removeMenu();
    this.shown = this.show(maximized);
    this.listen();
    this.load();
  }

  send(event: BridgeEvent): void {
    if (!this.win.isDestroyed()) this.win.webContents.send("lemonade:event", event);
  }

  get focused(): boolean {
    return !this.win.isDestroyed() && this.win.isFocused() && !this.refused;
  }

  /** Whether the person can see it. One that is about to be shown counts as seen. */
  get visible(): boolean {
    const { win } = this;
    return !win.isDestroyed() && (this.fresh || (win.isVisible() && !win.isMinimized()));
  }

  /**
   * Brings it forward, `clicked` for a click on a notification. Resolves whether it has the focus,
   * once the system has decided.
   */
  async come(clicked: boolean): Promise<boolean> {
    const ozone = app.commandLine.getSwitchValue("ozone-platform");
    const system = systemOf(process.platform, process.env, ozone);
    if (this.fresh) {
      await this.shown;
      if (this.win.isDestroyed()) return false;
      if (system !== "win32") {
        // The system decides about a window that has just appeared.
        await wait(SETTLED_MS);
        return this.focused;
      }
    }
    const focused = await comeForward(this.win, system, {
      clicked,
      steal: () => app.focus({ steal: true }),
      front: () => toFront(this.options.host, this.win.getNativeWindowHandle()),
    });
    if (system === "win32") this.refuse(!focused);
    return focused;
  }

  private refuse(refused: boolean): void {
    if (this.refused === refused || this.win.isDestroyed()) return;
    this.refused = refused;
    const { webContents } = this.win;
    if (refused) webContents.on("input-event", this.heard);
    else webContents.off("input-event", this.heard);
    this.options.onChange();
  }

  /** A window that believed it had the focus is not told when it gets it: what it hears says so. */
  private readonly heard = (_event: unknown, { type }: Electron.InputEvent) => {
    if (type === "mouseDown" || type === "rawKeyDown") this.refuse(false);
  };

  setGround(dark: boolean): void {
    this.win.setBackgroundColor(groundOf(dark));
  }

  setZoom(zoom: number): void {
    this.zoom = zoom;
    this.win.webContents.setZoomFactor(zoom);
  }

  /** The setup is over: the window takes the size it had before, or its first one. */
  endSetup(): void {
    if (!this.setup) return;
    this.setup = false;
    const opening = this.opening();
    this.place(opening);
    if (opening.maximized) this.win.maximize();
  }

  private opening(): Opening {
    if (this.setup) return openingBounds(SETUP, screens());
    let saved: unknown = null;
    try {
      saved = readJson(this.file);
    } catch {
      // The first start has none, and a damaged one is as good as none.
    }
    return openingBounds(saved, screens());
  }

  private place(opening: Opening): void {
    const { x, y, width, height } = opening;
    const here = screen.getDisplayMatching(this.win.getBounds()).workArea;
    const placed = x !== undefined && y !== undefined;
    this.win.setBounds(placed ? { x, y, width, height } : middleOf(opening, here));
  }

  private async show(maximized: boolean): Promise<void> {
    const drawn = new Promise<void>((done) => this.win.once("ready-to-show", () => done()));
    await Promise.race([drawn, wait(SHOW_MS)]);
    if (this.win.isDestroyed()) return;
    if (maximized) this.win.maximize();
    this.win.show();
    void wait(SETTLED_MS).then(() => {
      this.fresh = false;
      if (!this.win.isDestroyed()) this.options.onChange();
    });
  }

  private load(): void {
    if (this.win.isDestroyed()) return;
    showPage(this.win).catch((error: unknown) =>
      this.options.log(`The page could not be shown: ${String(error)}`),
    );
  }

  private listen(): void {
    const { win, options } = this;
    for (const change of [
      "focus",
      "blur",
      "show",
      "hide",
      "minimize",
      "restore",
      "maximize",
      "unmaximize",
    ] as const)
      win.on(change as "focus", () => {
        if (change === "focus" || change === "blur") this.refuse(false);
        options.onChange();
      });
    for (const change of ["resize", "move", "maximize", "unmaximize"] as const)
      win.on(change as "resize", () => {
        clearTimeout(this.saving);
        this.saving = setTimeout(() => this.save(), SAVE_AFTER_MS);
      });
    win.on("close", (event) => {
      if (!options.onClose()) return event.preventDefault();
      clearTimeout(this.saving);
      this.save();
    });
    const back = () => this.bringBack();
    screen.on("display-removed", back);
    screen.on("display-metrics-changed", back);
    win.on("closed", () => {
      screen.off("display-removed", back);
      screen.off("display-metrics-changed", back);
      options.onClosed();
    });
    // Chromium forgets the size of the interface with the page.
    win.webContents.on("did-navigate", () => win.webContents.setZoomFactor(this.zoom));
    win.webContents.on("render-process-gone", (_event, { reason }) => {
      if (win.isDestroyed()) return;
      const later = this.reloads.crashed(Date.now());
      options.log(`The page is gone (${reason}). It is loaded again in ${later} ms.`);
      options.onCrash();
      setTimeout(() => this.load(), later);
    });
  }

  private save(): void {
    if (this.setup || this.win.isDestroyed()) return;
    try {
      writeJson(this.file, { ...this.win.getNormalBounds(), maximized: this.win.isMaximized() });
    } catch {
      // The window opens at its first size next time.
    }
  }

  /** A window whose screen is gone comes back onto one that is there. */
  private bringBack(): void {
    if (this.win.isDestroyed()) return;
    const opening = openingBounds(this.win.getNormalBounds(), screens());
    if (opening.x === undefined) this.place(opening);
  }
}
