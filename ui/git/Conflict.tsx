import { Cut } from "../base/Tooltip.tsx";
import { KitButton } from "../kit/index.ts";
import { t } from "../l10n/index.ts";
import { isFarKey } from "../state/far.ts";
import { useHostReady } from "../state/shell.ts";
import { startTask, type Clash } from "./clash.ts";
import { Phrase } from "./parts.tsx";
import { Some } from "./Some.tsx";

export interface ConflictProps {
  project: string;
  clash: Clash;
  /** A push was to follow, and did not. */
  isPush?: boolean;
  /** It has the dark button of its card. */
  isMain?: boolean;
}

/**
 * The files that git cannot merge, and the way on: a task that begins with their names. A new task works
 * in a folder of this computer, so there is none for the folder of a paired one.
 */
export function Conflict({ project, clash, isPush = false, isMain = false }: ConflictProps) {
  const isReady = useHostReady();
  const { branch, into, files } = clash;
  return (
    <div className="git-clash" role="group" aria-label={t("git.clash")} tabIndex={-1} data-next="">
      <p>
        <Phrase text="git.clash.files" code={{ branch, into }} />
      </p>
      <Some label={t("git.clash")} all={files}>
        {(path) => (
          <li key={path}>
            <Cut>
              <code>{path}</code>
            </Cut>
          </li>
        )}
      </Some>
      <p className="git-note">{t(isPush ? "git.clash.unpushed" : "git.clash.unchanged")}</p>
      {isFarKey(project) ? (
        <p className="git-note">{t("farGit.clash.task")}</p>
      ) : (
        <div className="git-buttons">
          <KitButton
            small
            kind={isMain ? "dark" : "plain"}
            off={!isReady}
            onClick={() => startTask(clash)}
          >
            {t("git.clash.start")}
          </KitButton>
        </div>
      )}
    </div>
  );
}
