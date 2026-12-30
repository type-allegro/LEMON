// Whether the new conversations of a project connect by themselves (docs/inside.md section 4).
import { useData } from "./data.ts";

/** False for a project that this computer does not have. */
export const useJoins = (project: string | null): boolean =>
  useData((data) => data.projects.find(({ id }) => id === project)?.joins ?? false);
