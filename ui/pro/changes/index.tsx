// The changes of a day in Pro (docs/desktop.md sections 12.7 and 12.8): the sets at the left, their
// lines in the centre, what a set is about at the right, and the previews of an undo and of a result.
import { useMemo } from "react";
import { usePro } from "../state.ts";
import { ApplyDialog } from "./apply.tsx";
import { History } from "./history.tsx";
import { DayLines } from "./lines.tsx";
import { UndoDialog } from "./undo.tsx";
import "./changes.css";

export { Sets } from "./sets.tsx";
export { SetProperties } from "./properties.tsx";

/** The lines of the chosen set, or every set that changed one file. */
export default function Changes() {
  const history = usePro((pro) => pro.history);
  return history === null ? <DayLines /> : <History key={history} path={history} />;
}

export function ChangesDialogs() {
  const dialog = usePro((pro) => pro.dialog);
  // Each opening is a decision of its own, also of what was undone before.
  const id = useMemo(() => crypto.randomUUID(), [dialog]);
  if (dialog?.kind === "undo") return <UndoDialog key={id} id={id} target={dialog.target} />;
  return dialog?.kind === "apply" ? <ApplyDialog key={id} run={dialog.run} /> : null;
}
