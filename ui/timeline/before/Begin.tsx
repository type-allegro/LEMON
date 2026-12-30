// The line below the call, on the canvas as on the timeline (docs/inside.md section 3): a folder is
// opened and a task begun here, without an agent's terminal. The call stays what the screen says first.
import { KitButton } from "../../kit/KitButton.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useProject } from "../../state/data.ts";
import { runCommand, useOffered } from "../../state/keys.ts";
import { useShell } from "../../state/shell.ts";
import { canBegin } from "./canBegin.ts";
import "./begin.css";

/** Runs a command that the screen offers (Starts.tsx), and shows its keys. */
function Run({ id, text }: { id: "openFolder" | "newTask"; text: string }) {
  const offer = useOffered(id);
  return (
    <KitButton
      small
      keys={offer?.keys}
      off={!offer || offer.off}
      onClick={() => void runCommand(id)}
    >
      {text}
    </KitButton>
  );
}

export function Begin() {
  useLanguage();
  const hasProject = useProject() !== null;
  const canStart = useShell(({ agents }) => canBegin(agents));
  return (
    <div className="tl-begin">
      <p>{t(canStart ? "time.before.begin" : "time.before.begin.noAgent")}</p>
      <div>
        {/* The folder of an open project is chosen. */}
        {!(hasProject && canStart) && <Run id="openFolder" text={t("app.project.openFolder")} />}
        {canStart && <Run id="newTask" text={t("app.project.newTask")} />}
      </div>
    </div>
  );
}
