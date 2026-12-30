// The commit of the set on screen and the push of the branch (docs/inside.md section 7). An earlier
// moment has neither: git knows only what is in the folder now.
import { useMemo } from "react";
import { CommitBox, PushLine } from "../../git/index.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import type { Named } from "./Chart.tsx";
import { isOwn } from "./sets.ts";

export interface GitProps {
  /** Null: nothing was changed on this day, and what is committed can still be pushed. */
  named: Named | null;
  /**
   * The folder the set is in, for one of a paired computer the key of the project there (`folderOf` of
   * ui/state/keyed.ts). Without it, that of the project on screen.
   */
  folder?: string;
}

export function Git({ named, folder }: GitProps) {
  const shown = useRecorded((recorded) => recorded.project);
  const files = useMemo(() => named?.set.files.map(({ path }) => path) ?? [], [named]);
  if (shown === null) return null;
  const project = folder ?? shown;
  return (
    <>
      <div className="tl-git">
        {named && files.length > 0 ? (
          <CommitBox
            project={project}
            files={files}
            // The person's own changes have no task that names them.
            title={isOwn(named.set) ? "" : named.name}
            look="timeline"
            // The undo above it has the dark one.
            isMain={false}
          />
        ) : (
          <PushLine project={project} look="timeline" isQuiet />
        )}
      </div>
      {/* The folder here can have commits to push whatever set is open. */}
      {project !== shown && (
        <div className="tl-git">
          <PushLine project={shown} look="timeline" isQuiet />
        </div>
      )}
    </>
  );
}
