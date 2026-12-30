// The whole text of instructions and messages (docs/desktop.md chapter 9 and section 14.7), where an
// event has one line of them. A message never changes, so what came is kept, and each is asked for
// once. Until it is there, or when it does not come, the line of the event stands. Those of a paired
// computer have keys (ui/state/far.ts) and come from its host.
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { askHost } from "../bridge.ts";
import { keyOf, useFar, type Place } from "./far.ts";
import { whereIs } from "./keyed.ts";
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

const isAway = (event: number | undefined): boolean =>
  (whereIs(event ?? null)?.away ?? null) !== null;

/** The records of a project were emptied: the numbers of its events may come again. */
export function forgetWords(): void {
  asked = new Set();
  useKept.setState({ project: null, texts: NONE });
}

/** Some events of one host, by its place: a question never names those of two. */
interface Told {
  place: Place | null;
  events: readonly number[];
}

function byHost(events: readonly number[]): Told[] {
  const all = new Map<string, { place: Place | null; events: number[] }>();
  for (const id of events) {
    const place = whereIs(id);
    const host = place ? `${place.computer} ${place.project}` : "";
    const own = all.get(host);
    if (own) own.events.push(id);
    else all.set(host, { place, events: [id] });
  }
  return [...all.values()];
}

/** The last question to each paired computer that is under way or waits for the one before it. */
const last = new Map<string, Promise<void>>();

/** Asks a paired computer one question after the other, and the host of this one at once. */
function askInTurn(project: string, place: Place | null, events: number[]): void {
  for (const id of events) asked.add(id);
  if (!place) return void ask(project, null, events);
  const { computer } = place;
  const mine = asked;
  const run = async () => {
    if (mine === asked) await ask(project, place, events);
    if (last.get(computer) === next) last.delete(computer);
  };
  const next: Promise<void> = last.get(computer)?.then(run) ?? run();
  last.set(computer, next);
}

async function ask(project: string, place: Place | null, events: number[]): Promise<void> {
  const mine = asked;
  const reply = await askHost("app.words", { project, events });
  if (mine !== asked) return;
  // It is asked for again when the page has a reason to.
  if (!reply.ok) for (const id of events) mine.delete(id);
  else if (reply.result.words.length > 0)
    useKept.setState(({ texts }) => {
      const next = new Map(texts);
      for (const { event, text } of reply.result.words) next.set(keyOf(place, event), text);
      return { texts: next };
    });
}

/** The texts known of these events of a project, by the number or the key of the event. */
export function useWords(project: string | null, events: readonly number[]): Texts {
  const ready = useHostReady();
  const hosts = useMemo(() => byHost(events), [events]);
  // A host that is away is asked when it is back.
  const away = useFar(() =>
    hosts.flatMap(({ events: [id] }) => (isAway(id) ? [whereIs(id!)!.computer] : [])).join(),
  );
  useEffect(() => {
    if (project === null) return;
    if (useKept.getState().project !== project) {
      forgetWords();
      useKept.setState({ project });
    }
    for (const { place, events: own } of hosts) {
      if (place ? isAway(own[0]) : !ready) continue;
      const missing = own.filter((id) => !asked.has(id));
      // The newest are those on screen.
      for (let end = missing.length; end > 0; end -= MOST)
        askInTurn(project, place, missing.slice(Math.max(0, end - MOST), end));
    }
  }, [ready, project, hosts, away]);
  return useKept((kept) => (kept.project === project ? kept.texts : NONE));
}
