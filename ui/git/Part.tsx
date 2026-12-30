// The box of a part of git. For the folder of a paired computer it has a head that names the computer,
// and while that is away nothing in it can be pressed (docs/inside.md section 9.3).
import { useLayoutEffect, type HTMLAttributes, type RefObject } from "react";
import type { Project } from "../../shared/app.ts";
import { LOOK, type Look } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import type { Place } from "../state/far.ts";
import { isByKeys } from "../state/focus.ts";
import { isAway, usePlace, Where, whereText } from "../where/index.ts";
import { useOneOfSeveral } from "./folder.ts";
import { partOf } from "./parts.tsx";

/** The name of a project, with the folder above it where another one has the same name. */
export const namedOf = ({ name, above }: Pick<Project, "name" | "above">): string =>
  above ? `${name} (${above})` : name;

/** The line of a part whose computer is away, from what was read of it last. */
export const Since = ({ place }: { place: Place | null }) =>
  place && isAway(place) ? <p className="git-note git-since">{whereText(place)}</p> : null;

/** The control that had the focus is off once the computer is away: the focus stays in the part. */
export function useStay(box: RefObject<HTMLElement | null>, place: Place | null): void {
  const away = isAway(place);
  useLayoutEffect(() => {
    if (away && box.current?.contains(document.activeElement))
      box.current.focus({ focusVisible: isByKeys() });
  }, [away, box]);
}

export interface PartProps extends HTMLAttributes<HTMLDivElement> {
  ref: RefObject<HTMLDivElement | null>;
  project: string;
  look: Look;
  /** The class of its own. */
  own: string;
  /** What it is, for a screen reader. */
  label: string;
  /** It stands in another part, which has the head. */
  isInside?: boolean;
}

export function Part({
  ref,
  project,
  look,
  own,
  label,
  isInside = false,
  children,
  ...native
}: PartProps) {
  const place = usePlace(isInside ? null : project);
  const folder = useOneOfSeveral(project);
  useStay(ref, place);
  const common = { ...native, ref, role: "group", tabIndex: -1 };
  if (!place)
    return (
      <div {...common} className={partOf(LOOK[look], own)} aria-label={label}>
        {children}
      </div>
    );
  const name = t("farGit.part", { part: label, computer: place.name });
  return (
    <div
      {...common}
      className={partOf(LOOK[look], "git-there")}
      aria-label={folder ? `${name}, ${namedOf(folder)}` : name}
      data-away={isAway(place) ? "" : undefined}
    >
      <p className="git-where">
        <Where place={place} />
        {folder && (
          <span>
            {folder.name}
            {folder.above && <small>{folder.above}</small>}
          </span>
        )}
      </p>
      <Since place={place} />
      <fieldset role="none" className={own} disabled={isAway(place)}>
        {children}
      </fieldset>
    </div>
  );
}
