// The question before work in a copy is stopped (docs/desktop.md section 12.10): the copies go with it.
import type { Call } from "../../shared/app.ts";
import { Button, Dialog } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { useLoaded } from "../state/loaded.ts";

/** The branches of the copies without the folder that all of them stand in, as the workbench names them. */
const nameOf = (branch: string): string => branch.replace(/^lemonade\//, "");

export interface StopProps {
  call: Call;
  run: string;
  off: boolean;
  onYes: () => void;
  onClose: () => void;
}

export function Stop({ call, run, off, onYes, onClose }: StopProps) {
  const known = useLoaded("coderun.list", { workspace: call.project, run, limit: 1 }).data?.runs;
  const copies = known?.find(({ id }) => id === run)?.agents.map(({ branch }) => nameOf(branch));
  return (
    <Dialog
      open
      question
      onClose={onClose}
      title={t("say.ask")}
      start="footer button"
      footer={
        <>
          <Button onClick={onClose}>{t("say.ask.cancel")}</Button>
          <Button kind="danger" off={off} onClick={onYes}>
            {t("say.stop")}
          </Button>
        </>
      }
    >
      {copies?.length
        ? t("say.ask.lost", { count: copies.length, copies: copies.join(", ") })
        : t("say.ask.unknown")}
    </Dialog>
  );
}
