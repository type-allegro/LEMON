// Where a thing on screen is (docs/inside.md section 9.3). The lists of the window name a thing of a
// paired computer by a key; its place is found from that.
import { useMemo } from "react";
import type { Tool } from "../../shared/journal.ts";
import { useFar, type Place } from "../state/far.ts";
import { whereIs } from "../state/keyed.ts";
import { agentsOf } from "../lite/model.ts";

/**
 * The place of a conversation, a request, a session or a Run by its ID in the lists: null for one of
 * this computer. Drawn again when its computer goes away or comes back.
 */
export const usePlace = (key: string | number | null): Place | null => useFar(() => whereIs(key));

/** The places of several, in their order. */
export function usePlaces(keys: readonly string[]): readonly (Place | null)[] {
  const places = useFar(() => JSON.stringify(keys.map((key) => whereIs(key))));
  return useMemo(() => JSON.parse(places) as (Place | null)[], [places]);
}

/** Nothing of a computer that is away can be pressed. */
export const isAway = (place: Place | null): boolean => place !== null && place.away !== null;

/**
 * Those that can be pressed: of this computer, and of the paired ones that are connected. A number that
 * says how many wait counts these. While no computer is away it is the same list.
 */
export function useConnected<T extends { id: string }>(list: readonly T[]): readonly T[] {
  const gone = useFar(() =>
    JSON.stringify(list.flatMap(({ id }) => (isAway(whereIs(id)) ? [id] : []))),
  );
  return useMemo(() => {
    const ids = new Set(JSON.parse(gone) as string[]);
    return ids.size === 0 ? list : list.filter(({ id }) => !ids.has(id));
  }, [list, gone]);
}

export interface Worker {
  agent: Tool;
  /** Null for the agent on this computer. */
  place: Place | null;
}

/**
 * Who works on a step: its agents on this computer, then those of the paired ones, each once for each
 * computer. `calls` are all its conversations, and `agents` their agents.
 */
export function useWho({
  calls,
  agents,
}: {
  calls: readonly string[];
  agents: readonly Tool[];
}): readonly Worker[] {
  const places = usePlaces(calls);
  return useMemo(() => {
    const all = calls.map((call, at) => ({
      agent: agentsOf([call])[0],
      place: places[at] ?? null,
    }));
    const far = all.filter((one) => one.place !== null);
    if (far.length === 0) return agents.map((agent) => ({ agent, place: null }));
    const own = agents.filter((agent) =>
      all.some((one) => one.place === null && one.agent === agent),
    );
    const seen = new Set<string>();
    return [
      ...own.map((agent) => ({ agent, place: null })),
      ...far.flatMap(({ agent, place }) => {
        const name = `${agent} ${place!.computer}`;
        if (agent === undefined || seen.has(name)) return [];
        seen.add(name);
        return [{ agent, place }];
      }),
    ];
  }, [calls, agents, places]);
}
