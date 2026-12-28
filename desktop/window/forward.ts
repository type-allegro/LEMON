// Brings the window forward when the person asked for it (docs/desktop.md section 5.7, experiment E1).

/** What this needs of a BrowserWindow. */
export interface Frame {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isFocused(): boolean;
  restore(): void;
  hide(): void;
  show(): void;
  showInactive(): void;
  focus(): void;
  setAlwaysOnTop(top: boolean): void;
  flashFrame(flash: boolean): void;
}

export type System = "wayland" | "x11" | "win32" | "darwin";

/** What the window cannot do itself. */
export interface Means {
  /** The person clicked a notification of LEMON. */
  clicked?: boolean;
  /** macOS: takes the focus for the app. */
  steal?: () => void;
  /** Windows: puts the window in front of all others and says whether it is there. */
  front?: () => Promise<boolean>;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** After this the window has the focus, or the system refused it. */
export const SETTLED_MS = 600;
const HIDDEN_MS = 30;

const inFront = (win: Frame) => win.isVisible() && !win.isMinimized() && win.isFocused();

/** `ozone` is what Chromium was told to draw with. */
export function systemOf(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  ozone: string,
): System {
  if (platform === "win32" || platform === "darwin") return platform;
  return env.WAYLAND_DISPLAY && ozone !== "x11" ? "wayland" : "x11";
}

/**
 * Windows. The window lies above the others in any case. Whether it is also the one that hears the
 * keyboard is said by `front`: a window that was refused believes after `focus()` that it has the
 * focus. Over the notification centre only the program whose notification was clicked may take the
 * foreground, not one that it starts, so `focus()` goes first then.
 */
async function comeOnWindows(
  win: Frame,
  front: () => Promise<boolean>,
  clicked: boolean,
): Promise<boolean> {
  if (win.isMinimized()) win.restore();
  else if (!win.isVisible()) win.showInactive();
  win.setAlwaysOnTop(true);
  if (clicked) win.focus();
  const there = await front();
  if (win.isDestroyed()) return false;
  win.setAlwaysOnTop(false);
  if (!there) win.flashFrame(true);
  return there;
}

/** Resolves whether the window has the focus. */
export async function comeForward(
  win: Frame,
  system: System,
  { clicked = false, steal, front = () => Promise.resolve(false) }: Means = {},
): Promise<boolean> {
  if (system === "win32") return comeOnWindows(win, front, clicked);
  if (inFront(win)) return true;
  if (win.isMinimized()) win.restore();
  if (system === "wayland") {
    // The compositor gives the focus to a window that appears, and to no other.
    win.hide();
    await wait(HIDDEN_MS);
    if (win.isDestroyed()) return false;
    win.show();
  } else {
    win.show();
    if (system === "darwin") steal?.();
    else win.focus();
  }
  await wait(SETTLED_MS);
  return !win.isDestroyed() && win.isFocused();
}
