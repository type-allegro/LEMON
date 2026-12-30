// Work that begins in the app, on the canvas and on the timeline (docs/inside.md section 3,
// docs/desktop.md sections 5.8 and 12.10): a new task, and the folder of another project. Both are
// there before any conversation called, also in a window without a project. The window of the task is
// that of the workbench. Its work comes onto the screen with its conversation.
import { act } from "../bridge.ts";
import { tell } from "../kit/Toast.tsx";
import { t } from "../l10n/index.ts";
import { NewTask } from "../pro/start/task.tsx";
import { openDialog, usePro } from "../pro/state.ts";
import { useProject } from "../state/data.ts";
import { useCommand } from "../state/keys.ts";
import { orSay } from "../state/problem.ts";
import { useHostReady } from "../state/shell.ts";
import { useView } from "../state/view.ts";

/** The system's own window for folders is open: another press must not open a second one. */
let isChoosing = false;

/**
 * The project of the folder the person chooses is on screen then. False: none was chosen, and
 * nothing changed.
 */
async function openFolder(): Promise<boolean> {
  if (isChoosing) return false;
  isChoosing = true;
  const project = await orSay(act({ do: "folder" })).finally(() => (isChoosing = false));
  if (project === null) return false;
  useView.getState().showProject(project);
  return true;
}

/** A task belongs to a project: without one the folder is chosen first. */
async function newTask(hasProject: boolean): Promise<void> {
  // Another project closes the window of a task, so it opens once the project has changed.
  if (hasProject || (await openFolder())) openDialog({ kind: "task" });
}

const started = () => tell(t("time.started"));

/**
 * Offers both commands to the menu, the keys and the screens before a call, and shows the window of a
 * new task.
 */
export function Starts() {
  const off = !useHostReady();
  const hasProject = useProject() !== null;
  const dialog = usePro((pro) => pro.dialog);
  useCommand("newTask", { keys: "Ctrl N", off, run: () => void newTask(hasProject) });
  useCommand("openFolder", { keys: "Ctrl O", off, run: () => void openFolder() });
  // The host tells of a folder that was just chosen a moment later. What is typed belongs to its
  // project, so the window waits for it.
  return dialog?.kind === "task" && hasProject ? (
    <NewTask file={dialog.file} agent={dialog.agent} onStarted={started} />
  ) : null;
}
