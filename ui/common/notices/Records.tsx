// What the host says of its records (docs/desktop.md sections 14.1 and 16.1): it cannot write them
// now, which stands there as long as it is so, or a store that could not be read is kept under
// another name, which is said once for each file, also after a new start of the app.
import type { Coded } from "../../../shared/journal.ts";
import { act } from "../../bridge.ts";
import { Button, ToldNotice } from "../../base/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useShell } from "../../state/shell.ts";
import { changeSettings } from "../../state/view.ts";

/** When the store was set aside that this is about, null for a line about now. */
const keptAt = ({ args }: Coded): number | null => (typeof args.at === "number" ? args.at : null);

/** What there is to say, null for nothing. Closing the line of a file closes those of older ones. */
export function useRecords(): Coded | null {
  const records = useData((data) => data.records);
  const closed = useShell((shell) => shell.settings?.keptClosed ?? 0);
  const at = records && keptAt(records);
  return at !== null && at <= closed ? null : records;
}

export function OfRecords({ records }: { records: Coded }) {
  const at = keptAt(records);
  const said = tc(records);
  if (at === null)
    return (
      <ToldNotice about={records.code} icon="warn">
        {said}
      </ToldNotice>
    );
  return (
    <ToldNotice
      about={`${records.code} ${at}`}
      icon="warn"
      why={String(records.args.path)}
      actions={<Button onClick={() => void act({ do: "data" })}>{t("notice.kept.show")}</Button>}
      onClose={() => changeSettings({ keptClosed: at })}
    >
      {said}
    </ToldNotice>
  );
}
