import { useEffect, useMemo } from "react";
import type { Bridge } from "../contract";
import { AppProvider } from "./context";
import { createCommands } from "./commands";
import { createHost } from "./host";
import { Shell } from "./Shell";
import { createAppStore, type AppEnv } from "./store";

/** Hands text to the user through the browser's download mechanism. No network is involved. */
export function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** `localStorage`, or undefined when the window blocks it. The layout is only a convenience. */
function layoutStorage(): AppEnv["storage"] {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function envFor(bridge: Bridge): AppEnv {
  return {
    storage: layoutStorage(),
    host: createHost(bridge),
    info: bridge.info,
    windowAction: (action) => bridge.windowAction(action),
    download: downloadText,
  };
}

/** Creates the store for one environment, connects on mount and renders the shell. */
export function App({ env }: { env: AppEnv }) {
  const store = useMemo(() => createAppStore(env), [env]);
  const commands = useMemo(() => createCommands(store), [store]);
  useEffect(() => {
    void store.getState().connect();
  }, [store]);
  return (
    <AppProvider store={store} commands={commands}>
      <Shell />
    </AppProvider>
  );
}
