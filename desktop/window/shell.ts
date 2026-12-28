// The page of the window and what it cannot do (docs/desktop.md section 10.2).
import { app, session } from "electron";
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { rmSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** This file is dist/app/desktop/window/shell.js; the page is in dist/ui. */
const PAGE_FOLDER = join(import.meta.dirname, "..", "..", "..", "ui");
const PAGE = join(PAGE_FOLDER, "index.html");
export const PRELOAD = join(import.meta.dirname, "..", "preload.cjs");

export const showPage = (win: BrowserWindow): Promise<void> => win.loadFile(PAGE);

const samePath = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

function pathOf(url: string): string | null {
  try {
    return samePath(fileURLToPath(url));
  } catch {
    return null;
  }
}

/** Only the main frame of our window, showing our page, is listened to. */
export function trusted(win: BrowserWindow | null, event: IpcMainEvent | IpcMainInvokeEvent) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  const frame = event.senderFrame;
  return frame === win.webContents.mainFrame && pathOf(frame.url) === samePath(PAGE);
}

/** For how long the folder Chromium makes for dictionaries is looked for: it comes from a thread. */
const DICTIONARIES_MS = 30_000;

function dropDictionaries(until: number): void {
  try {
    rmSync(join(app.getPath("userData"), "Dictionaries"), { recursive: true, force: true });
  } catch {
    // In use right now: the next look removes it.
  }
  if (Date.now() < until) setTimeout(() => dropDictionaries(until), 500).unref();
}

/** Call before the app is ready. No page navigates, opens a window or downloads a dictionary. */
export function lockContents(): void {
  app.on("web-contents-created", (_event, contents) => {
    for (const leave of ["will-navigate", "will-frame-navigate", "will-redirect"] as const)
      contents.on(leave as "will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  app.on("session-created", (created) => {
    created.setSpellCheckerEnabled(false);
    created.setSpellCheckerLanguages([]);
    dropDictionaries(Date.now() + DICTIONARIES_MS);
    created.on("will-download", (event) => event.preventDefault());
  });
}

/** Call when the app is ready. The page gets files of its own folder, no network and no device. */
export function lockSession(): void {
  const own = session.defaultSession;
  own.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  own.setPermissionCheckHandler(() => false);
  own.setDevicePermissionHandler(() => false);
  own.webRequest.onBeforeRequest((details, callback) => {
    const inside = pathOf(details.url)?.startsWith(samePath(PAGE_FOLDER) + sep) ?? false;
    const drawn = details.url.startsWith("data:") || details.url.startsWith("blob:");
    const tools = details.url.startsWith("devtools:");
    callback({ cancel: !(inside || drawn || tools) });
  });
}
