import { createContext, useContext, type ReactNode } from "react";
import { useStore } from "zustand";
import type { Command } from "./commands";
import type { App, AppStore } from "./store";

interface Shared {
  store: AppStore;
  commands: readonly Command[];
}
const Context = createContext<Shared | null>(null);

export function AppProvider({ store, commands, children }: Shared & { children: ReactNode }) {
  return <Context.Provider value={{ store, commands }}>{children}</Context.Provider>;
}

function shared() {
  const value = useContext(Context);
  if (!value) throw new Error("AppProvider is missing.");
  return value;
}

/** Reads one slice of the app state. The selector must return a primitive or a stable reference. */
export function useApp<T>(selector: (app: App) => T): T {
  return useStore(shared().store, selector);
}

/** The store itself, for event handlers that read the newest state. */
export function useAppStore(): AppStore {
  return shared().store;
}

export function useCommands(): readonly Command[] {
  return shared().commands;
}

/** One command by ID. Throws for an unknown ID so a typo cannot hide. */
export function useCommand(id: string): Command {
  const command = shared().commands.find((c) => c.id === id);
  if (!command) throw new Error("Unknown command " + id);
  return command;
}

/** Which commands are enabled now. Re-renders only when that set changes. */
export function useEnabled(): (id: string) => boolean {
  const { commands } = shared();
  // Commands read the store themselves, so any store change re-evaluates this string.
  const key = useApp(() => commands.map((c) => (c.enabled() ? "1" : "0")).join(""));
  return (id) => key[commands.findIndex((c) => c.id === id)] === "1";
}
