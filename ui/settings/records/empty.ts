// Emptying the records of projects (`app.empty`, docs/desktop.md section 14.4).
import { askHost } from "../../bridge.ts";
import { forgetLoaded } from "../../state/loaded.ts";
import { useEmptied } from "./emptied.ts";

export interface NotEmptied {
  project: string;
  message: string;
}

/** One project after the other. What the host refuses, such as a project with running work, is told. */
export async function empty(projects: readonly string[]): Promise<NotEmptied[]> {
  const refused: NotEmptied[] = [];
  for (const project of projects) {
    const reply = await askHost("app.empty", { project, change: crypto.randomUUID() });
    if (!reply.ok) refused.push({ project, message: reply.error.message });
  }
  if (refused.length < projects.length) {
    forgetLoaded();
    useEmptied.setState(({ times }) => ({ times: times + 1 }));
  }
  return refused;
}
