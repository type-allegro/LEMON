// LEMON's values in VS Code's global state.
//
// VS Code keeps the global state of an extension as one object. Every stored copy comes back to the
// extension host and replaces the object in memory, so an update made while an older copy is on its
// way back is lost with it. Through `globalState` the updates go one at a time, each after the one
// before it was stored.

import type * as vscode from "vscode";

export type State = Pick<vscode.Memento, "get" | "update">;

class OneAtATime implements State {
  private readonly waiting = new Map<string, unknown>();
  private running: Promise<void> | null = null;

  constructor(private readonly state: State) {}

  /** A value that still waits to be stored is the value. */
  get<T>(key: string): T | undefined;
  get<T>(key: string, fallback: T): T;
  get<T>(key: string, fallback?: T): T | undefined {
    const value = this.waiting.has(key)
      ? (this.waiting.get(key) as T | undefined)
      : this.state.get<T>(key);
    return value === undefined ? fallback : value;
  }

  /** Resolves once it is stored. Of two values that wait under one key only the newer is. */
  update(key: string, value: unknown): Promise<void> {
    this.waiting.set(key, value);
    this.running ??= this.run();
    return this.running;
  }

  private async run(): Promise<void> {
    const failures: unknown[] = [];
    // A Map hands out what is added while it is walked, so this ends when nothing waits.
    for (const [key, value] of this.waiting) {
      this.waiting.delete(key);
      try {
        await this.state.update(key, value);
      } catch (error) {
        failures.push(error);
      }
    }
    this.running = null;
    if (failures.length) throw failures[0];
  }
}

const states = new WeakMap<State, OneAtATime>();

/** The global state of the extension: the only way LEMON reads and writes it. */
export function globalState(context: { globalState: State }): State {
  let state = states.get(context.globalState);
  if (!state) states.set(context.globalState, (state = new OneAtATime(context.globalState)));
  return state;
}

/** One value this window owns: read once at the start, then as it was last set. */
export function kept<T>(
  context: { globalState: State },
  key: string,
): { get(): T | null; set(value: T | null): void } {
  const state = globalState(context);
  let value = state.get<T | null>(key, null);
  return {
    get: () => value,
    set: (next) => {
      value = next;
      void state.update(key, next ?? undefined);
    },
  };
}
