// The texts of the files on screen (`changes.file`, docs/desktop.md section 12.7): each file is asked
// for when it comes on screen and again when it was changed, however many files there are.
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ChangeFileDetail, ChangeScope } from "../../../shared/changes.ts";
import { open, type Loaded } from "../../state/loaded.ts";
import { share } from "../../state/share.ts";

/** What a file is asked for with. `version` is another one when its texts are. */
export interface Asked {
  id: string;
  path: string;
  scope: ChangeScope;
  version: string;
}
export type Text = Loaded<ChangeFileDetail>;

/** So many files are kept new at the same time; the others keep what they had. */
const WATCHED = 40;

interface Held {
  asked: Asked;
  text: Text;
  entry: ReturnType<typeof open<"changes.file">>;
  stop: (() => void) | null;
}

export class Texts {
  readonly #project: string;
  #asked = new Map<string, Asked>();
  /** The one that was wanted last stands last. */
  readonly #held = new Map<string, Held>();
  #now: ReadonlyMap<string, Text> = new Map();
  #watchers = new Set<() => void>();

  constructor(project: string) {
    this.#project = project;
  }

  readonly read = (): ReadonlyMap<string, Text> => this.#now;

  readonly watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher);
    return () => {
      this.#watchers.delete(watcher);
      if (this.#watchers.size === 0) for (const held of this.#held.values()) this.#leave(held);
    };
  };

  /** The files there are now. One that was asked for and is another one now is asked for again. */
  take(files: readonly Asked[]): void {
    this.#asked = new Map(files.map((file) => [file.id, file]));
    for (const [id, held] of this.#held) {
      const asked = this.#asked.get(id);
      if (asked?.version === held.asked.version) continue;
      if (asked) this.want(id);
      else {
        this.#leave(held);
        this.#held.delete(id);
        this.#put(id, null);
      }
    }
  }

  readonly want = (id: string): void => {
    const asked = this.#asked.get(id);
    if (!asked) return;
    const { scope, path } = asked;
    const before = this.#held.get(id);
    const entry = open("changes.file", { workspace: this.#project, scope, path });
    if (before && before.entry !== entry) this.#leave(before);
    const held: Held = before?.stop
      ? { ...before, asked }
      : { asked, entry, stop: null, text: before?.text ?? entry.read() };
    this.#held.delete(id);
    this.#held.set(id, held);
    held.stop ??= entry.watch(() => this.#look(id));
    entry.changed(asked.version);
    this.#look(id);
    this.#rest();
  };

  readonly again = (id: string): void => this.#held.get(id)?.entry.again();

  #look(id: string): void {
    const held = this.#held.get(id);
    if (!held) return;
    const text = share(held.text, held.entry.read());
    if (text === held.text && this.#now.has(id)) return;
    held.text = text;
    this.#put(id, text);
  }

  /** Lets go of the oldest that have their answer. */
  #rest(): void {
    const watched = [...this.#held.values()].filter(({ stop }) => stop !== null);
    for (const held of watched.slice(0, -WATCHED)) if (!held.text.asking) this.#leave(held);
  }

  #leave(held: Held): void {
    held.stop?.();
    held.stop = null;
  }

  #put(id: string, text: Text | null): void {
    const now = new Map(this.#now);
    if (text) now.set(id, text);
    else now.delete(id);
    this.#now = now;
    for (const watcher of this.#watchers) watcher();
  }
}

/** The texts of `files` as far as they were wanted, by the `id` of each. */
export function useTexts(project: string, files: readonly Asked[]) {
  const texts = useMemo(() => new Texts(project), [project]);
  const now = useSyncExternalStore(texts.watch, texts.read);
  useLayoutEffect(() => texts.take(files), [texts, files]);
  return { texts: now, want: texts.want, again: texts.again };
}

/** `next` with every part that is equal taken from what was drawn before. */
export function useShared<T>(next: T): T {
  const [kept, setKept] = useState(next);
  const shared = useMemo(() => share(kept, next), [kept, next]);
  useEffect(() => setKept(shared), [shared]);
  return shared;
}
