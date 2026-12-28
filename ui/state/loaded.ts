// A view's own data: a diff, a list of events, the reach of a file (docs/desktop.md section 9.4). It
// is asked for while the view is on screen, and again when something it shows changed. Two views of
// the same thing share one question and one answer.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import { askHost, type Problem } from "../bridge.ts";
import { hostReady, useShell } from "./shell.ts";
import { forgetWords } from "./words.ts";

export interface Loaded<T> {
  /** `empty` is for the hook only: there is an answer with nothing in it. */
  state: "loading" | "ready" | "empty" | "failed";
  /** The last answer. It stays while a newer one is asked for, and when that fails. */
  data: T | null;
  /** Why the last question failed. */
  problem: Problem | null;
  asking: boolean;
}

/** Answers of views that were left, so that going back shows them at once. */
const KEPT = 40;
const NOTHING: Loaded<never> = { state: "loading", data: null, problem: null, asking: false };

class Entry {
  readonly key: string;
  #now: Loaded<unknown> = NOTHING;
  #ask: () => ReturnType<typeof askHost>;
  #watchers = new Set<() => void>();
  /** What the view showed when the last question went out. */
  #seen: string | undefined;
  #more = false;
  #turn = 0;
  #stop = () => {};

  constructor(key: string, ask: () => ReturnType<typeof askHost>) {
    this.key = key;
    this.#ask = ask;
  }

  read = () => this.#now;

  watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher);
    if (this.#watchers.size === 1) {
      this.#seen = undefined;
      this.#stop = useShell.subscribe((now, before) => {
        if (hostReady(now) === hostReady(before)) return;
        this.#turn += 1;
        this.#put({ asking: false });
        if (hostReady(now)) this.again();
      });
      this.again();
    }
    return () => {
      this.#watchers.delete(watcher);
      if (this.#watchers.size > 0) return;
      this.#stop();
      forgetOld();
    };
  };

  get watched(): boolean {
    return this.#watchers.size > 0;
  }

  /** `what` names the state of what the view shows; the question goes out when it is another one. */
  changed = (what: string) => {
    const first = this.#seen === undefined;
    if (what === this.#seen) return;
    this.#seen = what;
    // The view tells it for the first time right after `watch`, which has asked already.
    if (!first) this.again();
  };

  /** Lets go of the host's state, for an entry nobody will ask again. */
  end = () => this.#stop();

  again = () => {
    if (!this.watched || !hostReady()) return;
    if (this.#now.asking) this.#more = true;
    else void this.#load();
  };

  async #load(): Promise<void> {
    const turn = this.#turn;
    this.#more = false;
    this.#put({ asking: true });
    const reply = await this.#ask();
    if (turn !== this.#turn) return;
    if (reply.ok) this.#put({ state: "ready", data: reply.result, problem: null, asking: false });
    else
      this.#put({
        state: this.#now.state === "ready" ? "ready" : "failed",
        problem: reply.error,
        asking: false,
      });
    if (this.#more) this.again();
  }

  #put(change: Partial<Loaded<unknown>>): void {
    this.#now = { ...this.#now, ...change };
    for (const watcher of this.#watchers) watcher();
  }
}

const entries = new Map<string, Entry>();

function forgetOld(): void {
  let over = entries.size - KEPT;
  for (const [key, entry] of entries) {
    if (over <= 0) return;
    if (entry.watched) continue;
    entries.delete(key);
    over -= 1;
  }
}

/** For tests, and for a project whose records were emptied. */
export function forgetLoaded(): void {
  for (const entry of entries.values()) entry.end();
  entries.clear();
  forgetWords();
}

/** The one place of an answer: the same method with the same parameters is the same entry. */
export function open<M extends LemonMethod>(
  method: M,
  params: Params<M>,
): Omit<Entry, "read"> & { read: () => Loaded<Result<M>> } {
  const key = JSON.stringify([method, params]);
  let entry = entries.get(key);
  // The one used last stands last, so the oldest are forgotten first.
  entries.delete(key);
  entry ??= new Entry(key, () => askHost(method, params));
  entries.set(key, entry);
  return entry as Omit<Entry, "read"> & { read: () => Loaded<Result<M>> };
}

const still = () => () => {};
const nothing = () => NOTHING;

export interface LoadOptions<T> {
  /**
   * The state of what the view shows, such as the time a plan changed. The question goes out again
   * when it changes. News of other things do not ask again.
   */
  changed?: string | number;
  /** Whether an answer has nothing to show. */
  empty?: (data: T) => boolean;
}

/** `params` null: the view does not know yet what to ask for. */
export function useLoaded<M extends LemonMethod>(
  method: M,
  params: Params<M> | null,
  { changed, empty }: LoadOptions<Result<M>> = {},
): Loaded<Result<M>> & { again: () => void } {
  const asked = params === null ? null : JSON.stringify(params);
  const watch = useCallback(
    (watcher: () => void) =>
      asked === null ? still() : open(method, JSON.parse(asked) as Params<M>).watch(watcher),
    [method, asked],
  );
  const read = (): Loaded<Result<M>> => (params === null ? nothing() : open(method, params).read());
  const now = useSyncExternalStore(watch, read);

  useEffect(() => {
    if (asked !== null && changed !== undefined)
      open(method, JSON.parse(asked) as Params<M>).changed(String(changed));
  }, [method, asked, changed]);
  const again = useCallback(() => {
    if (asked !== null) open(method, JSON.parse(asked) as Params<M>).again();
  }, [method, asked]);

  const isEmpty = now.state === "ready" && now.data !== null && empty?.(now.data) === true;
  return { ...now, state: isEmpty ? "empty" : now.state, again };
}
