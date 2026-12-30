// The project a request comes from, for its line where another project is on screen
// (docs/canvas-timeline.md section 15.1).
import type { AppRequest } from "../../shared/app.ts";
import { t } from "../l10n/index.ts";
import { useData } from "../state/data.ts";
import { useFar, type FarRequest, type Place } from "../state/far.ts";

export interface From {
  /** The project here by its name, or `<project> on <computer>` for one that only is there. */
  name: string;
  /** Only the paired computer has the project: there is none here to go to. */
  isThere: boolean;
  /** Null for a request of this computer. */
  place: Place | null;
  /**
   * `<project> on <computer>` for every request of a paired computer, for what holds in the project
   * there. The name for one of this computer.
   */
  whole: string;
}

/** Its name there, and the computer alone where the project was taken off the list there. */
function nameThere({ there, place }: Pick<FarRequest, "there" | "place">): string {
  const computer = place.name;
  if (!there) return t("far.on", { computer });
  const project = there.above === null ? there.name : `${there.above}/${there.name}`;
  return t("far.project", { project, computer });
}

export function useFrom({ id, project }: Pick<AppRequest, "id" | "project">): From {
  const far = useFar(({ requests }) => requests.find(({ key }) => key === id));
  const here = useData(({ projects }) => projects.find((one) => one.id === project)?.name);
  const name = here ?? t("ask.elsewhere");
  if (!far) return { name, isThere: false, place: null, whole: name };
  const whole = nameThere(far);
  const isThere = far.project === null;
  return { name: isThere ? whole : name, isThere, place: far.place, whole };
}
