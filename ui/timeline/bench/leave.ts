// The ways out of a field with text that is not saved (docs/inside.md section 10): another file, another
// tab, a view, an earlier moment, the other mode, another project. Whatever leads there writes the state
// of the timeline or of the window, so it is held here, and goes on once the person answered. A field
// that is not on screen holds nothing: what was typed in it stays (edits.ts).
import { useView } from "../../state/view.ts";
import { useTimeline, type Chosen } from "../state.ts";
import { askFirst, isUnsaved, useEdits } from "./edits.ts";

/** What one press wants, which may be more than one change. */
let wanted: (() => void)[] | null = null;

/** Does it at once while nothing is typed, else after the question. */
function hold(of: string, go: () => void): void {
  if (!isUnsaved(useEdits.getState().drafts[of])) return askFirst(of, go);
  if (wanted) return void wanted.push(go);
  const all = (wanted = [go]);
  queueMicrotask(() => (wanted = null));
  // The question stands in the view, below the settings.
  if (useView.getState().over !== null) useView.getState().setOver(null);
  askFirst(of, () => all.forEach((one) => one()));
}

/** Whether the field on screen is gone after this change. */
function leaves(of: string, change: Partial<Chosen>): boolean {
  const { tab, page, wide, at, file } = { ...useTimeline.getState(), ...change };
  const path = useEdits.getState().drafts[of]?.path;
  return tab !== "time" || page !== null || wide || at !== null || file !== path;
}

const { set } = useTimeline.getState();
useTimeline.setState({
  set(change) {
    const { shown } = useEdits.getState();
    if (shown === null || !leaves(shown, change)) set(change);
    else hold(shown, () => set(change));
  },
});

const { setMode, showProject } = useView.getState();
useView.setState({
  setMode(mode) {
    const { shown } = useEdits.getState();
    if (shown === null || mode === useView.getState().mode) setMode(mode);
    else hold(shown, () => setMode(mode));
  },
  showProject(project, request) {
    const { shown } = useEdits.getState();
    if (shown === null || project === useView.getState().project) showProject(project, request);
    else hold(shown, () => showProject(project, request));
  },
});
