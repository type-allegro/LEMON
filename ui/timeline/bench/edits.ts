// What is typed in the files of the workbench and not saved (docs/inside.md section 10, `Editing a
// file`). It is kept for each file while the window is open, also while no field shows it. Nothing here
// writes a file but `save`, through `file.write` of the host.
import { create } from "zustand";
import type { Result } from "../../../shared/host.ts";
import { announce } from "../../base/Announcer.tsx";
import { askHost, type Problem } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { decide, forgetDecisions, PRESS_MS, useDecisions } from "../../state/decide.ts";
import { isFarKey, ofKey, useFar } from "../../state/far.ts";
import { open } from "../../state/loaded.ts";
import { hostReady } from "../../state/shell.ts";
import { tellUnsaved } from "../../state/unsaved.ts";
import { useView } from "../../state/view.ts";
import { useTimeline } from "../state.ts";
import { useLocal } from "./local.ts";
import { inField, inFile, startOf } from "./typing.ts";

/** The host writes files up to this size. */
const MOST = 1024 * 1024;
/** The height of a line, and what stands above the first one (Bench.css, ui/kit/kit.css). */
export const LINE = 21;
export const ABOVE = 6;

type OnDisk = Result<"journal.file">;

/** Whether the field takes a file. `no`: the host did not give it as text. */
export function editable({ text, hash, size }: OnDisk): "yes" | "large" | "no" {
  if (size > MOST) return "large";
  return text === null || hash === null ? "no" : "yes";
}

/** Where the field stands: how far it is scrolled, and the caret. */
export interface Spot {
  top: number;
  caret: number;
}

export interface Draft {
  /** The project here, or the key of the one on a paired computer: it is read and written there. */
  project: string;
  path: string;
  /** The file as the host gave it, with its hash. */
  read: string;
  was: string;
  /** The same as the field has it, and what stands in the field now. */
  first: string;
  text: string;
  spot: Spot;
  /** Goes up when the text of the field is another one that nobody typed. */
  turn: number;
}

/** What was saved, until the host tells of the change itself. */
export interface Saved {
  /** How many changes it had told of (`changedOf`). */
  changed: number;
  before: string;
  text: string;
  was: string;
  hash: string;
  at: number;
}

/**
 * `Discard the changes to <name>?` `go` is what the person wanted when it came up, null to read the
 * file again.
 */
export interface Question {
  of: string;
  go: (() => void) | null;
}

export interface Edits {
  /** By `keyOf`, like all that follows. */
  drafts: Readonly<Record<string, Draft>>;
  saved: Readonly<Record<string, Saved>>;
  question: Question | null;
  /** The file whose field is on screen. */
  shown: string | null;
  /** The caret is wanted in the field. */
  caret: boolean;
  /** Why `Edit` or `Reload` did not come to its end. */
  told: { of: string; why: "large" | Problem } | null;
  /** The line at which the lines go on where the field was. */
  left: { of: string; line: number } | null;
}

export const useEdits = create<Edits>(() => ({
  ...{ drafts: {}, saved: {}, question: null },
  ...{ shown: null, caret: false, told: null, left: null },
}));
const { getState: now, setState: put } = useEdits;

/** The name of a file here, and of the decision that saves it. */
export const keyOf = (project: string, path: string): string => `file:${project}:${path}`;

export const isUnsaved = (draft: Draft | undefined): boolean =>
  draft !== undefined && draft.text !== draft.first;
export const unsaved = (of: string) => (edits: Edits) => isUnsaved(edits.drafts[of]);

function without<T>(all: Readonly<Record<string, T>>, of: string): Readonly<Record<string, T>> {
  const { [of]: _gone, ...others } = all;
  return others;
}

function change(of: string, by: Partial<Draft>): void {
  const { drafts } = now();
  const draft = drafts[of];
  if (draft) put({ drafts: { ...drafts, [of]: { ...draft, ...by } } });
}

export const type = (of: string, text: string): void => change(of, { text });
export const keepSpot = (of: string, spot: Spot): void => change(of, { spot });
export const wantCaret = (caret: boolean): void => put({ caret });

/** Where each field on screen stands now. The draft is told only when its field goes. */
export const spots = new Map<string, () => Spot>();

// ---- reading -----------------------------------------------------------------------------------

/** The files that are on their way, so that a second press asks for nothing. */
const coming = new Set<string>();

/** The file as it stands in the folder now, null with the reason in `told`. */
async function readNow(project: string, path: string): Promise<OnDisk | null> {
  const of = keyOf(project, path);
  if (coming.has(of)) return null;
  coming.add(of);
  put({ told: null });
  const reply = await askHost("journal.file", { workspace: project, path });
  coming.delete(of);
  if (!reply.ok) put({ told: { of, why: reply.error } });
  else if (editable(reply.result) === "yes") return reply.result;
  else if (editable(reply.result) === "large") sayLarge(of);
  return null;
}

export const sayLarge = (of: string): void => put({ told: { of, why: "large" } });

/** Goes up with the changes the host of a folder tells of: the one here, or that of a paired computer. */
function changedOf(project: string): number {
  const { place } = ofKey(project);
  if (!place) return useRecorded.getState().changed;
  return useFar.getState().computers[place.computer]?.seq ?? 0;
}

/** Whether the file on screen is still this one. A file there is so as long as it was opened there. */
function isOn(project: string, path: string): boolean {
  const { file, at } = useTimeline.getState();
  if (file !== path || at !== null) return false;
  if (!isFarKey(project)) return useView.getState().project === project;
  const { copy } = useLocal.getState();
  return copy?.file === path && copy.place === project;
}

/** Turns the lines of a file into its field, with the line that was at the top still there. */
export async function edit(project: string, path: string, line: number): Promise<void> {
  // The file on screen can be the one that changed most, and another one does so any moment. After the
  // editing the version of the folder is on screen, where the copies have some of their own. A file of
  // a paired computer is on screen because it was opened there.
  if (!isFarKey(project)) {
    useTimeline.getState().set({ file: path });
    useLocal.setState({ copy: { file: path, place: "" } });
  }
  const file = await readNow(project, path);
  if (!file || !isOn(project, path)) return;
  const of = keyOf(project, path);
  const { drafts, saved } = now();
  if (drafts[of]) return;
  const first = inField(file.text!);
  const caret = startOf(first, line);
  const spot = { top: line > 1 ? ABOVE + (line - 1) * LINE : 0, caret };
  const draft = { project, path, read: file.text!, was: file.hash!, first, text: first, spot };
  put({
    drafts: { ...drafts, [of]: { ...draft, turn: 0 } },
    saved: without(saved, of),
    caret: true,
  });
}

/** Puts the file as it is now into the field. When it cannot be read what was typed stays. */
async function readAgain(of: string): Promise<void> {
  const { project, path } = now().drafts[of] ?? {};
  if (project === undefined || path === undefined) return;
  const file = await readNow(project, path);
  const draft = now().drafts[of];
  if (!file || !draft) return;
  const first = inField(file.text!);
  change(of, { read: file.text!, was: file.hash!, first, text: first, turn: draft.turn + 1 });
  forgetDecisions([of], []);
  put({ caret: true });
}

// ---- saving ------------------------------------------------------------------------------------

export async function save(of: string): Promise<void> {
  const draft = now().drafts[of];
  if (!draft || !isUnsaved(draft)) return;
  const { project, path, read, was, text: typed } = draft;
  const text = inFile(read, typed);
  put({ told: null });
  const taken = await decide(of, "file.write", { project, path, text, was });
  const { question, saved, drafts } = now();
  const isAsked = question?.of === of;
  if (!taken) {
    const { state } = useDecisions.getState()[of] ?? {};
    // The reason stands where the question did.
    if (isAsked && state === "refused") put({ question: null });
    // It came right after another decision, and nobody presses it again: no save is lost.
    if (state === undefined && hostReady()) setTimeout(() => void save(of), PRESS_MS);
    return;
  }
  forgetDecisions([of], []);
  const { hash } = taken.answer;
  // Two saves can come before the host tells of the first.
  const before = saved[of]?.hash === was ? saved[of].before : read;
  const changed = changedOf(project);
  put({ saved: { ...saved, [of]: { changed, before, text, was, hash, at: Date.now() } } });
  open("journal.file", { workspace: project, path }).again();
  // Each save is news, also when the words are the same.
  announce(t("time.edit.saved"), hash);
  // What was typed since then is not saved yet.
  const isOver = drafts[of]?.text === typed;
  if (!isOver) return change(of, { read: text, was: hash, first: typed });
  end(of);
  if (!isAsked) return;
  // Nothing is lost any more by what the person wanted meanwhile.
  put({ question: null });
  question.go?.();
}

/** The host tells of the change itself by now, or somebody else wrote the file. */
export function forgetSaved(of: string): void {
  const { saved } = now();
  if (saved[of]) put({ saved: without(saved, of) });
}

/** What was said about a file goes with it. */
export function forgetTold(of: string): void {
  if (now().told?.of === of) put({ told: null });
}

// ---- leaving -----------------------------------------------------------------------------------

/** Ends the editing, and what was typed goes. */
export function end(of: string): void {
  const { drafts, told } = now();
  const draft = drafts[of];
  if (!draft) return;
  const { top } = spots.get(of)?.() ?? draft.spot;
  const line = 1 + Math.max(0, Math.round((top - ABOVE) / LINE));
  put({
    drafts: without(drafts, of),
    left: { of, line },
    told: told?.of === of ? null : told,
  });
  forgetDecisions([of], []);
}

/** Does what ends the editing or the text in the field, after the question where something is lost. */
export function askFirst(of: string, go: Question["go"]): void {
  if (isUnsaved(now().drafts[of])) return put({ question: { of, go } });
  if (go === null) return void readAgain(of);
  end(of);
  go();
}

/** `Discard` as the answer. */
export function discard(): void {
  const { question } = now();
  if (!question) return;
  put({ question: null });
  if (question.go === null) return void readAgain(question.of);
  end(question.of);
  question.go();
}

/** `Keep editing`: the person goes on in the field. */
export const keepEditing = (): void => put({ question: null, caret: true });

// ---- a file of a paired computer ---------------------------------------------------------------

/** What the field on screen needs before it goes: the question, where something is typed in it. */
function leaveField(go: () => void): void {
  const { shown } = now();
  if (shown === null) go();
  else askFirst(shown, go);
}

/**
 * Shows a file of a folder on a paired computer (docs/canvas-timeline.md section 15.3). `folder` is the
 * key of the project there. Until another file is opened it is that one, whatever is here at its path.
 */
export function openThere(folder: string, file: string): void {
  if (now().shown !== null && isOn(folder, file)) return;
  leaveField(() => {
    useTimeline.getState().set({ page: null, tab: "time", wide: false, file });
    useLocal.setState({ copy: { file, place: folder } });
  });
}

// Whoever else opens a file, in the tree, on the board or in a step, means the one of this computer.
const { set } = useTimeline.getState();
useTimeline.setState({
  set(change) {
    const { copy } = useLocal.getState();
    if (change.file === undefined || copy === null || !isFarKey(copy.place)) return set(change);
    const go = () => {
      useLocal.setState({ copy: null });
      set(change);
    };
    // One that the field shows is asked about also when the other one has the same path (leave.ts).
    const { shown, drafts } = now();
    if (shown !== null && drafts[shown]?.project === copy.place) askFirst(shown, go);
    else go();
  },
});

// ---- closing the window ------------------------------------------------------------------------

/** The main process asks before the window closes over text that is not saved (10.3). */
useEdits.subscribe(({ drafts }) =>
  tellUnsaved("files", Object.values(drafts).filter(isUnsaved).length),
);
