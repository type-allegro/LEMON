// The code of the project on screen as the engine's index has it (docs/desktop.md section 12.3): one
// graph of its files, for the tree, the map, the finder and the properties.
import { create } from "zustand";
import type { FlowGraph } from "../../../shared/flow.ts";
import { askHost, type Problem } from "../../bridge.ts";
import { useShell } from "../../state/shell.ts";
import { Loop, pause, type Here } from "./loop.ts";
import { useRecorded } from "./recorded.ts";

export interface Code {
  project: string | null;
  /** The last answer, null before the first. While the project is read it has no files yet. */
  graph: FlowGraph | null;
  /** Why the last question failed. */
  problem: Problem | null;
}

const nothing = (project: string | null): Code => ({ project, graph: null, problem: null });
export const useCode = create<Code>(() => nothing(null));

/** While a large project is read for the first time, how often its count is asked for. */
const READING_MS = 500;
/** The least time between two questions. */
const PAUSE_MS = 250;
/** So many times as long as the last answer took. A graph of ten thousand files takes a while. */
const REST = 10;

/** Which news and which changes the graph on screen knows. */
let news = -1;
let known = "";

/** What the graph says beside the code: the checks, and which of them are older than a change. */
const events = () => {
  const { changed, checked } = useRecorded.getState();
  return `${changed} ${checked}`;
};

async function read(here: Here): Promise<boolean> {
  const { project, graph } = useCode.getState();
  // The events come first: an answer from before them would be asked for once more after them.
  if (project === null || useRecorded.getState().state === "loading") return false;
  const heard = useShell.getState().news;
  if (graph !== null && graph.indexing === null && events() === known) {
    if (heard <= news) return false;
    // A branch that was switched changes files without an event of anybody.
    const status = await askHost("flow.status", { workspace: project });
    if (!here()) return false;
    news = heard;
    if (!status.ok || status.result.revision === graph.revision) {
      await pause(PAUSE_MS);
      return true;
    }
  }
  const [asked, began] = [events(), performance.now()];
  const reply = await askHost("flow.graph", { workspace: project, level: "file", others: true });
  if (!here()) return false;
  if (!reply.ok) {
    useCode.setState({ problem: reply.error });
    return false;
  }
  [known, news] = [asked, heard];
  useCode.setState({ graph: reply.result, problem: null });
  const rest = REST * (performance.now() - began);
  await pause(reply.result.indexing ? READING_MS : Math.max(PAUSE_MS, rest));
  return true;
}

const loop = new Loop(read);

/** Asks once more after a failure. */
export const readCodeAgain = loop.wake;

/** Keeps the graph equal to the code while Pro is on screen. Returns how to stop. */
export function startCode(): () => void {
  const look = () => {
    const { project } = useRecorded.getState();
    if (project !== useCode.getState().project) {
      loop.stop();
      [news, known] = [-1, ""];
      useCode.setState(nothing(project), true);
    } else if (events() === known) return;
    loop.wake();
  };
  look();
  const stops = [useRecorded.subscribe(look), loop.start()];
  return () => stops.forEach((stop) => stop());
}
