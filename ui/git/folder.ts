// The folder that a part of git is about (docs/inside.md section 9.3). Two computers that work in one
// repository are one project on screen and two folders. The one of a paired computer is named by the key
// of the project there: what is asked with that name goes to its host (ui/state/route.ts), and is asked
// again when that computer was read anew.
import type { AppRequest, Project } from "../../shared/app.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import { useRecorded } from "../pro/data/recorded.ts";
import { useData } from "../state/data.ts";
import { useFar, type FarComputer, type FarProject } from "../state/far.ts";
import { folderOf, whereIs } from "../state/keyed.ts";
import { open, useLoaded, type LoadOptions } from "../state/loaded.ts";
import { useHostReady } from "../state/shell.ts";
import { isAway, usePlace } from "../where/index.ts";

/** Whether something can be done there now: the host of this computer is there, and so is the other one. */
export function useReady(project: string | null): boolean {
  const isReady = useHostReady();
  return !isAway(usePlace(project)) && isReady;
}

/** A number of the paired computer that has the folder, null for a folder of this one. */
const useThere = (project: string, of: "seq" | "runs"): number | null =>
  useFar(({ computers }) => {
    const place = whereIs(project);
    const read: FarComputer | undefined = place ? computers[place.computer] : undefined;
    return place && (read?.[of] ?? 0);
  });

/** Another number once somebody wrote a file of the folder or committed there. */
export function useNews(project: string): number {
  const own = useRecorded((recorded) => (recorded.project === project ? recorded.changed : 0));
  return useThere(project, "seq") ?? own;
}

/** Another number once work in copies of the folder changed. */
export function useRunNews(project: string): number {
  const own = useData(({ runs }) => runs);
  return useThere(project, "runs") ?? own;
}

/**
 * Asks about a folder, as `useLoaded` does. A computer that is away is asked nothing: what it said last
 * stays, and it is asked again when it is back.
 */
export function useAsked<M extends LemonMethod>(
  project: string,
  method: M,
  params: Params<M> | null,
  options?: LoadOptions<Result<M>>,
) {
  const away = isAway(usePlace(project));
  const asked = useLoaded(method, away ? null : params, options);
  const now =
    away && params !== null
      ? { ...open(method, params).read(), asking: false, again: asked.again }
      : asked;
  // That it went away under the question is no answer. It is asked again when it is back.
  return now.problem?.kind === "away" ? { ...now, problem: null } : now;
}

/** The folders that paired computers have of the repository of a project here. */
export function useFolders(project: string | null): readonly FarProject[] {
  const all = useFar(({ projects }) => projects);
  return project === null ? [] : all.filter(({ here }) => here === project);
}

/**
 * The project there, when its computer has several folders of the repository: a name of the computer alone
 * does not say then which one it is.
 */
export const useOneOfSeveral = (project: string): Project | null =>
  useFar(({ projects }) => {
    const own = projects.find(({ key }) => key === project);
    if (!own?.project.repo) return null;
    const isLike = ({ key, place, project: { repo } }: FarProject) =>
      key !== project && place.computer === own.place.computer && repo === own.project.repo;
    return projects.some(isLike) ? own.project : null;
  });

const folders = new Map<string, string>();
/**
 * The folder that the result of a request went into. The host tells of a request only for some seconds
 * after it ended, and the commit of its files stands there longer. A key that is in no list leads to the
 * folder of the project on screen, which can be another one of that computer: so the first answer counts.
 */
export function folderOfResult({ id, project }: Pick<AppRequest, "id" | "project">): string {
  const folder = folders.get(id) ?? folderOf(id, project);
  folders.set(id, folder);
  return folder;
}
