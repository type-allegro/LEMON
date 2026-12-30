// The branches that can come into the checked-out one (docs/inside.md section 9.1). They are those of
// the project, whatever set is open, and an earlier moment has none: nothing is applied from the past.
// Below them each paired computer that works in the repository has the push and the branches of its own
// folder (section 9.3), for as long as they have something to say.
import { Fragment } from "react";
import { BranchList, PushLine, useFolders } from "../../git/index.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import type { GitProps } from "./Git.tsx";

/** `folder` as `Git` above it has it: the push of that one stands there. */
export function Branches({ folder }: Pick<GitProps, "folder">) {
  const project = useRecorded((recorded) => recorded.project);
  const folders = useFolders(project);
  return (
    <>
      <div className="tl-branches">
        {project !== null && <BranchList project={project} look="timeline" />}
      </div>
      {folders.map(({ key }) => (
        <Fragment key={key}>
          {key !== folder && (
            <div className="tl-git">
              <PushLine project={key} look="timeline" isQuiet />
            </div>
          )}
          <div className="tl-branches">
            <BranchList project={key} look="timeline" isQuiet />
          </div>
        </Fragment>
      ))}
    </>
  );
}
