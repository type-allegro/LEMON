/// <reference lib="dom" />
// The only thing the page gets: window.lemonade with call, on and act.
import { contextBridge, ipcRenderer } from "electron";
import type { Action, Bridge, BridgeEvent, Reply } from "../shared/bridge.ts" with {
  "resolution-mode": "import",
};

async function ask(channel: string, ...args: unknown[]): Promise<Reply> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as Reply;
  } catch {
    const message = "The request could not be sent.";
    return { ok: false, error: { kind: "invalid", message, code: null } };
  }
}

const bridge: Bridge = {
  call: (method, params, options) => ask("lemonade:call", method, params, options),
  on(listener) {
    const hear = (_event: unknown, event: BridgeEvent) => {
      listener(event);
      // The question is with the page now. Without this word the window closes after 2 s, as it does
      // when the page hangs or its listener fails (docs/desktop.md section 10.3).
      if (event.type === "closing") ipcRenderer.send("lemonade:heard");
    };
    ipcRenderer.on("lemonade:event", hear);
    ipcRenderer.send("lemonade:listen");
    return () => void ipcRenderer.removeListener("lemonade:event", hear);
  },
  act: (action: Action) => ask("lemonade:act", action),
};

if (location.protocol === "file:") contextBridge.exposeInMainWorld("lemonade", bridge);
