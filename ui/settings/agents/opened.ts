// A settings file of an agent that is open in the settings or in the first setup (docs/inside.md
// section 10, `Repairs (37)`). It is edited as a file in the timeline is, but the main process reads
// and saves it: it is no file of a project. After a save its agent is connected again.
import { create } from "zustand";
import type { Tool } from "../../../shared/journal.ts";
import { announce } from "../../base/Announcer.tsx";
import { act, type Problem } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { whyNot } from "../../state/problem.ts";
import { tellUnsaved } from "../../state/unsaved.ts";
import { useView } from "../../state/view.ts";
import { inField, inFile } from "../../timeline/bench/typing.ts";
import { usePage } from "../page.ts";
import { connect, say, useConnecting } from "./connecting.ts";

export interface Opened {
  agent: Tool;
  path: string;
  /** The file as the main process gave it, with its hash. */
  read: string;
  was: string;
  /** The same as a field has it, and what stands in the field. Null while nothing is edited. */
  first: string;
  text: string | null;
  /** Goes up when the text of the field is another one that nobody typed. */
  turn: number;
  doing: "read" | "save" | "connect" | null;
  /** Why it was not read or saved. */
  problem: Problem | null;
  /** The question stands there. What the person wanted when it came up. */
  question: (() => void) | null;
  /** It was saved, and its agent was connected again after that. */
  isTried: boolean;
}

interface Files {
  file: Opened | null;
  /** The file the person came back from, until the focus is at it again. */
  left: Pick<Opened, "agent" | "path"> | null;
}

export const useOpened = create<Files>(() => ({ file: null, left: null }));
const { getState: now, setState: put } = useOpened;

const change = (by: Partial<Opened>): void =>
  put(({ file }) => ({ file: file && { ...file, ...by } }));

export const isUnsaved = (file: Opened | null): boolean =>
  file !== null && file.text !== null && file.text !== file.first;

/** The window asks before it closes over what was typed here too (docs/desktop.md section 10.3). */
useOpened.subscribe(({ file }) => tellUnsaved("agent", isUnsaved(file) ? 1 : 0));

/** Counts what was opened: an answer that comes after its file was closed changes nothing. */
let opened = 0;

/** `Open it`. When the file cannot be read, its agent says why. */
export async function openFile(agent: Tool, path: string): Promise<void> {
  if (useConnecting.getState().doing) return;
  useConnecting.setState({ doing: { what: "open", agents: [agent], path }, refused: null });
  const reply = await act({ do: "agentFile", agent, path });
  if (!reply.ok) {
    const refused = { agents: [agent], message: whyNot(reply.error) };
    return useConnecting.setState({ doing: null, refused });
  }
  useConnecting.setState({ doing: null });
  const { text, hash } = reply.result;
  opened += 1;
  put({
    file: {
      ...{ agent, path, read: text, was: hash, first: inField(text), text: null, turn: 0 },
      ...{ doing: null, problem: null, question: null, isTried: false },
    },
  });
}

/** The file as it is now. False when it could not be read: then all stays, with the reason. */
async function readNow(): Promise<boolean> {
  const { file } = now();
  if (!file || file.doing) return false;
  const mine = opened;
  change({ doing: "read", problem: null });
  const reply = await act({ do: "agentFile", agent: file.agent, path: file.path });
  if (mine !== opened) return false;
  change({ doing: null });
  if (!reply.ok) {
    change({ problem: reply.error });
    return false;
  }
  const { text, hash } = reply.result;
  change({ read: text, was: hash, first: inField(text) });
  return true;
}

/** Turns the text into a field. It is read again: what is on screen can be an hour old. */
export async function edit(): Promise<void> {
  if (now().file?.text !== null || !(await readNow())) return;
  put(({ file }) => ({ file: file && { ...file, text: file.first, isTried: false } }));
}

export const type = (text: string): void => change({ text });

/** `Reload`: the file as it is now stands in the field. */
async function readAgain(): Promise<void> {
  if (!(await readNow())) return;
  put(({ file }) => ({ file: file && { ...file, text: file.first, turn: file.turn + 1 } }));
}

/**
 * Saves what was typed, and connects the agent again: that is what the file was opened for. With
 * `returns` the list the file was opened from is there again meanwhile, as in the first setup.
 */
export async function save(returns = false): Promise<void> {
  const { file } = now();
  // Two of them would write the same files.
  if (!file || !isUnsaved(file) || file.doing || useConnecting.getState().doing) return;
  const mine = opened;
  const { agent, path, read, was } = file;
  const text = inFile(read, file.text!);
  change({ doing: "save", problem: null });
  const reply = await act({ do: "agentFileSave", agent, path, text, was });
  if (mine !== opened) return;
  // The reason stands where the question did.
  if (!reply.ok) return change({ doing: null, problem: reply.error, question: null });
  const { hash } = reply.result;
  // Each save is news, also when the words are the same.
  announce(t("time.edit.saved"), hash);
  const go = now().file?.question;
  change({
    ...{ read: text, was: hash, first: inField(text), text: null },
    ...{ doing: "connect", question: null },
  });
  // In that list the file is tried again as with its button, and keeps its line until the answer.
  const connecting = connect([agent], returns ? path : undefined);
  // Nothing is lost any more by what the person wanted meanwhile.
  go?.();
  if (returns && mine === opened) goBack();
  await connecting;
  if (returns) return say(agent);
  if (mine !== opened) return;
  change({ doing: null, isTried: true });
  // Connect wrote its own entries into it.
  await readNow();
}

// ---- leaving -----------------------------------------------------------------------------------

/** Does what loses the text in the field, after the question where something was typed. */
function askFirst(go: () => void): void {
  if (isUnsaved(now().file)) change({ question: go });
  else go();
}

/** `Discard` as the answer. */
export function discard(): void {
  const go = now().file?.question;
  change({ question: null });
  go?.();
}
export const keepEditing = (): void => change({ question: null });

/** Ends the editing, and what was typed goes. */
const end = (): void => change({ text: null, problem: null });
function close(): void {
  opened += 1;
  put({ file: null });
}

export const stopEditing = (): void => askFirst(end);
export const reload = (): void => askFirst(() => void readAgain());
export const goBack = (): void =>
  askFirst(() => {
    const { file } = now();
    close();
    put({ left: file && { agent: file.agent, path: file.path } });
  });

/** Does what leads away from the page with the file, and closes the file. */
export const leaveFor = (go: () => void): void =>
  askFirst(() => {
    close();
    go();
  });

/** The agent page is gone after this change: then the file is closed too, or the person is asked. */
function leaves(stay: () => void, go: () => void): void {
  if (!isUnsaved(now().file)) return close();
  stay();
  leaveFor(go);
}

// Whatever leads away writes one of these two: another page, the cross, a key, a notification.
usePage.subscribe(({ page }, before) => {
  if (now().file === null || before.page !== "agents" || page === "agents") return;
  leaves(
    () => usePage.setState({ page: "agents" }),
    () => usePage.setState({ page }),
  );
});
useView.subscribe(({ over }, before) => {
  if (now().file === null || before.over !== "settings" || over === "settings") return;
  leaves(
    () => useView.getState().setOver("settings"),
    () => useView.getState().setOver(over),
  );
});
