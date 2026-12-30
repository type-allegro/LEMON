// What the person chose in the workbench that no other view speaks of. Another project begins anew.
import { create } from "zustand";
import { useView } from "../../state/view.ts";

export interface Local {
  /** Whose version of a file is on screen, where several copies have one of their own. */
  copy: { file: string; place: string } | null;
  /** The whole file, not only the lines round what changed. */
  whole: boolean;
  /** The tree lies over the code: a window without room for it beside. */
  drawer: boolean;
  /** The last change of the plan the person has seen (`PlanChanged.at`). */
  seen: number | null;
  /** The moment the files were just brought back to, null when that was not a moment ago. */
  went: number | null;
  /** The expected end of the plan: how far right the board goes while it follows now (moves.ts). */
  end: number | null;
}

const FIRST: Local = {
  ...{ copy: null, whole: false, drawer: false },
  ...{ seen: null, went: null, end: null },
};

export const useLocal = create<Local>(() => FIRST);

useView.subscribe((now, before) => {
  if (now.project !== before.project) useLocal.setState(FIRST, true);
});
