// The things of a paired computer as the lists of this window hold them (docs/inside.md section 9.3).
// Every ID in them is a key of ui/state/far.ts: two hosts that give the same ID stay two things, and a
// request finds its computer by what it names (ui/state/route.ts). The steps of a plan keep their IDs:
// they belong to the one plan that is on screen.
import type { AppRequest, Call } from "../../shared/app.ts";
import type { CodeRun } from "../../shared/coderun.ts";
import { keyOf, ofKey, placeAt, useFar, type FarState, type Place } from "./far.ts";

const text = (place: Place, id: string | null): string | null =>
  id === null ? null : keyOf(place, id);
const number = (place: Place, id: number | null): number | null =>
  id === null ? null : keyOf(place, id);

/**
 * The project a thing of this place belongs to on this computer: the one here that is the same
 * repository, else the key of the project there, which no list of projects has.
 */
export function projectHere(
  place: Place,
  { projects }: Pick<FarState, "projects"> = useFar.getState(),
): string {
  const there = projects.find(
    (one) => one.place.computer === place.computer && one.project.id === place.project,
  );
  return there?.here ?? keyOf(place, place.project);
}

/** A conversation of a paired computer. `project` is the one it belongs to here. */
export function callHere(place: Place, call: Call, project: string): Call {
  return {
    ...call,
    id: keyOf(place, call.id),
    project,
    run: text(place, call.run),
    session: number(place, call.session),
  };
}

function detailHere(place: Place, detail: AppRequest["detail"]): AppRequest["detail"] {
  switch (detail.kind) {
    case "plan":
      return { ...detail, plan: text(place, detail.plan) };
    case "apply":
      return {
        ...detail,
        run: keyOf(place, detail.run),
        ...(detail.rest && { rest: { ...detail.rest, of: keyOf(place, detail.rest.of) } }),
      };
    case "conflict":
      return { ...detail, run: keyOf(place, detail.run) };
    default:
      return detail;
  }
}

/** A request of a paired computer. `project` is the one it belongs to here. */
export function requestHere(place: Place, request: AppRequest, project: string): AppRequest {
  return {
    ...request,
    id: keyOf(place, request.id),
    project,
    call: text(place, request.call),
    session: number(place, request.session),
    offers: request.offers.map((offer) => ({
      ...offer,
      rule: { ...offer.rule, session: number(place, offer.rule.session) },
    })),
    detail: detailHere(place, request.detail),
  };
}

/** Work in copies of a paired computer, as `coderun.list` of its host tells it. */
export function runHere(computer: string, run: CodeRun): CodeRun {
  const place = placeAt(computer, run.workspace);
  return {
    ...run,
    id: keyOf(place, run.id),
    workspace: projectHere(place),
    successor: text(place, run.successor),
    ...(run.rest && { rest: { ...run.rest, of: keyOf(place, run.rest.of) } }),
    agents: run.agents.map((agent) => ({ ...agent, session: number(place, agent.session) })),
  };
}

/**
 * Where the thing of a key is: null for this computer. Read inside `useFar`, so that it is drawn again
 * when its computer goes away or comes back: `useFar(() => whereIs(call.id))`.
 */
export const whereIs = (key: string | number | null): Place | null =>
  key === null ? null : typeof key === "number" ? ofKey(key).place : ofKey(key).place;

/**
 * The project whose folder a thing is in, as a screen names it to the host: for a thing of a paired
 * computer the key of the project there, else `project`, the one here. Two computers that work in one
 * repository are one project on screen and two folders: what a conversation there changed is committed,
 * pushed, checked and undone in the folder there, and what is asked with this name goes to its host
 * (route.ts). Read inside `useFar`, as `whereIs` is.
 */
export function folderOf(thing: string | number | null, project: string): string {
  const place = whereIs(thing);
  return place ? keyOf(place, place.project) : project;
}
