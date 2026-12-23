// The only thing the renderer gets: window.lemon with call, info and windowAction.
import { contextBridge, ipcRenderer } from "electron";

/**
 * What call resolves with. A refusal is a value, never a rejection: contextBridge copies only
 * message and stack of an Error, so an error kind on an Error would not reach the page.
 */
type Reply =
  | { ok: true; result: unknown }
  | { ok: false; error: { message: string; kind: string; data?: unknown } };

interface Bridge {
  call(method: string, params: Record<string, unknown>, options?: unknown): Promise<Reply>;
  info: { platform: string; version: string; osSandbox: boolean };
  windowAction(action: "minimize" | "maximize" | "close"): void;
}

const info = ipcRenderer.sendSync("lemon:info") as Bridge["info"];

const bridge: Bridge = {
  async call(method, params, options) {
    try {
      return (await ipcRenderer.invoke("lemon:call", method, params, options)) as Reply;
    } catch {
      return { ok: false, error: { kind: "invalid", message: "The request could not be sent." } };
    }
  },
  info: { platform: info.platform, version: info.version, osSandbox: info.osSandbox },
  windowAction(action) {
    ipcRenderer.send("lemon:window", action);
  },
};

// Only the application page gets the bridge. The error page (a data: URL) gets nothing.
if (location.protocol === "file:") contextBridge.exposeInMainWorld("lemon", bridge);
