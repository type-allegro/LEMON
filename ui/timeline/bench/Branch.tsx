// A new branch from the earlier moment on screen (docs/inside.md section 8): what the host made of it,
// and a task that begins there. The branch has the files as an undo of everything since would leave
// them. The folder stays as it is, and so does the moment. In the folder of a paired computer its host
// makes the branch, and a task begins there and not here (docs/canvas-timeline.md section 15.5).
import { useLayoutEffect, useRef } from "react";
import type { Result } from "../../../shared/host.ts";
import { announce } from "../../base/Announcer.tsx";
import { Cut } from "../../base/Tooltip.tsx";
import { nameIn } from "../../canvas/two/say.ts";
import { useDeed } from "../../git/deed.ts";
import { KitButton } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { openDialog } from "../../pro/state.ts";
import type { Place } from "../../state/far.ts";
import { useHostReady } from "../../state/shell.ts";

export type Made = Result<"branch.at">;

/**
 * What came of the last press at this moment is kept, also while the part is not on screen. `folder` is
 * the project here, or the one of a paired computer by its key.
 */
export const useBranch = (folder: string | null, at: number) =>
  useDeed(`time.branch:${folder}:${at}`, "branch.at", folder);

const saidOf = ({ files }: Made): string =>
  `${t("time.branch.files", { count: files })} ${t("time.branch.folder")}`;

/** Nothing moves when the branch is there, so a screen reader is told of it, and of its computer. */
export function tellMade(made: Made, place: Place | null): void {
  const { branch } = made;
  const said = place
    ? t("farBack.made", { branch, computer: nameIn(place) })
    : t("time.branch.made", { branch });
  announce(`${said} ${saidOf(made)}`);
}

/** So much height of the part it needs. */
export const HEIGHT = 136;

export interface BranchProps {
  made: Made;
  /** It was made a moment ago, and comes into view. */
  isNew: boolean;
  /** Where its folder is. Null for this computer. */
  place?: Place | null;
}

export function Branch({ made, isNew, place = null }: BranchProps) {
  const { branch } = made;
  const ready = useHostReady();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (isNew) box.current?.scrollIntoView({ block: "nearest" });
  }, [isNew, branch]);
  return (
    <div ref={box} className="tl-rw-made">
      <h4 className="tl-h4">{t("time.branch")}</h4>
      <Cut className="tl-rw-name">
        <code>{branch}</code>
      </Cut>
      <p className="tl-pn">{saidOf(made)}</p>
      {place ? (
        // The window of a new task begins work in a folder of this computer.
        <p className="tl-pn">{t("farBack.task", { computer: nameIn(place) })}</p>
      ) : (
        <KitButton off={!ready} onClick={() => openDialog({ kind: "task", base: branch })}>
          {t("time.branch.task")}
        </KitButton>
      )}
    </div>
  );
}
