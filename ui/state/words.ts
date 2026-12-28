// The whole text of instructions and messages (docs/desktop.md chapter 9 and section 14.7), where an
// event has one line of them. A message never changes, so what came is kept, and each is asked for
// once. Until it is there, or when it does not come, the line of the event stands.
import { useEffect } from "react";
import { create } from "zustand";
import { askHost } from "../bridge.ts";
import { useHostReady } from "./shell.ts";

/** So many the host tells at once. */
const MOST = 100;

type Texts = ReadonlyMap<number, string>;
const NONE: Texts = new Map();

interface Kept {
  project: string | null;
  texts: Texts;
}
/** Those of one project: what another one says is asked for when it is on screen. */
const useKept = create<Kept>(() => ({ project: null, texts: NONE }));
/** What the host was asked for, also what it does not have. */
let asked = new Set<number>();

/** The records of a project were emptied: the numbers of its events may come again. */
export function forgetWords(): void {
  asked = new Set();
  useKept.setState({ project: null, texts: NONE });
}

async function ask(project: string, events: number[]): Promise<void> {
  const mine = asked;
  for (const id of events) mine.add(id);
  const reply = await askHost("app.words", { project, events });
  if (mine !== asked) return;
  // It is asked for again when the page has a reason to.
  if (!reply.ok) for (const id of events) mine.delete(id);
  else if (reply.result.words.length > 0)
    useKept.setState(({ texts }) => {
      const next = new Map(texts);
      for (const { event, text } of reply.result.words) next.set(event, text);
      return { texts: next };
    });
}

/** The texts known of these events of a project, by the number of the event. */
export function useWords(project: string | null, events: readonly number[]): Texts {
  const ready = useHostReady();
  useEffect(() => {
    if (!ready || project === null) return;
    if (useKept.getState().project !== project) {
      forgetWords();
      useKept.setState({ project });
    }
    const missing = events.filter((id) => !asked.has(id));
    // The newest are those on screen.
    for (let end = missing.length; end > 0; end -= MOST)
      void ask(project, missing.slice(Math.max(0, end - MOST), end));
  }, [ready, project, events]);
  return useKept((kept) => (kept.project === project ? kept.texts : NONE));
}
