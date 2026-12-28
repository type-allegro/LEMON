// Work that begins in the app (docs/desktop.md sections 12.6, 12.10 and 14.7). Each of these stands in
// another place of the workbench.
import { useEffect } from "react";
import { act } from "../../bridge.ts";
import { useProject } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { orSay } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { openDialog, setFinding, usePro } from "../state.ts";
import { startBegun } from "./begun.ts";
import { Finder } from "./finder.tsx";
import { NewTask } from "./task.tsx";
import { startUsed } from "./used.ts";

export { default } from "./compare.tsx";
export { WorkProperties } from "./work.tsx";

/** The system's own window for folders is open: another press must not open a second one. */
let isChoosing = false;

/** The project of the folder the person chooses is on screen then (5.8, 12.10). */
async function openFolder(): Promise<void> {
  if (isChoosing) return;
  isChoosing = true;
  const project = await orSay(act({ do: "folder" })).finally(() => (isChoosing = false));
  if (project !== null) useView.getState().showProject(project);
}

const startAll = () => {
  const stops = [startUsed(), startBegun()];
  return () => stops.forEach((stop) => stop());
};

/** Over the workbench: a new task and the finder. It offers their commands and `openFolder`. */
export function StartDialogs() {
  const ready = useHostReady();
  const hasProject = useProject() !== null;
  const dialog = usePro((pro) => pro.dialog);
  const finding = usePro((pro) => pro.finding);
  useEffect(startAll, []);
  useCommand("find", { keys: "Ctrl K", run: () => setFinding(true) });
  useCommand("newTask", {
    keys: "Ctrl N",
    off: !ready || !hasProject,
    run: () => openDialog({ kind: "task" }),
  });
  // In an empty window nothing begins here: a call brings the first project.
  useCommand("openFolder", {
    keys: "Ctrl O",
    off: !ready || !hasProject,
    run: () => void openFolder(),
  });
  return (
    <>
      {dialog?.kind === "task" && <NewTask file={dialog.file} agent={dialog.agent} />}
      {finding && <Finder />}
    </>
  );
}
