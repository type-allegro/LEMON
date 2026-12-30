// An undo as the host previews it, and its one press (docs/desktop.md section 12.8). Taking an undo
// back is an undo too: of the episode the first one was recorded as.
import { useState } from "react";
import { create } from "zustand";
import type { RevertPreview, RevertTarget } from "../../../shared/changes.ts";
import type { Result } from "../../../shared/host.ts";
import type { Problem } from "../../bridge.ts";
import { useRecorded } from "../../pro/data/recorded.ts";
import { useDecision } from "../../state/decide.ts";
import { useAt, useFolder, type FolderThere } from "./folder.ts";

/**
 * How many of these decisions were taken. One that was taken is done for good (`useDecision`), and the
 * same files can be undone, brought back and undone again.
 */
const useTaken = create<{ count: number }>(() => ({ count: 0 }));
const taken = () => useTaken.setState(({ count }) => ({ count: count + 1 }));

/** A decision that can be made again after it was taken. `tried`: its refusal belongs on screen. */
export function useAgain(about: string) {
  const count = useTaken((all) => all.count);
  const [tried, setTried] = useState(false);
  const { send, off, busy, refused } = useDecision(`tl:${about}:${count}`);
  const sent: typeof send = async (method, params) => {
    setTried(true);
    const answer = await send(method, params);
    if (answer) taken();
    return answer;
  };
  return { send: sent, off, busy, refused: tried ? refused : null };
}

export interface Revert {
  /** Null until the host told it, and for a target there is none of. */
  preview: RevertPreview | null;
  /** Why the host told none. */
  problem: Problem | null;
  again: () => void;
  /** It can be pressed: the preview is of now, and the host of the folder is there. */
  ready: boolean;
  busy: boolean;
  refused: string | null;
  /** What the host did. Null when it did nothing; then `refused` says why. */
  apply: (retire?: number[]) => Promise<Result<"revert.apply"> | null>;
}

/** `there`: the folder of a paired computer that the target is in. Its host previews and undoes it. */
export function useRevert(target: RevertTarget | null, there?: FolderThere): Revert {
  const folder = useFolder(there);
  const { project, isThere } = folder;
  const asked = project && target ? { workspace: project, target } : null;
  const loaded = useAt(folder, "revert.preview", asked);
  const { data, asking, problem, again } = loaded;
  // Both computers can have the same files to undo of the same step.
  const about = `undo:${there ? `${there.key}:` : ""}${JSON.stringify(target)}`;
  const { send, off, busy, refused } = useAgain(about);
  /** What went out last. While its answer is lost, the same is sent again and counts once. */
  const [sent, setSent] = useState<{ preview: string; digest: string } | null>(null);
  const isNew = data !== null && !asking && !problem;

  const apply = async (retire: number[] = []) => {
    if (!project || !data || !isNew || !isThere) return null;
    const { id: preview, digest } = data;
    const now = sent?.digest === digest ? sent : { preview, digest };
    const answer = await send("revert.apply", { workspace: project, ...now, retire });
    setSent(answer || now === sent ? null : now);
    // What is true now: what is left to undo, or why it was refused.
    again();
    return answer?.answer ?? null;
  };
  return {
    ...{ preview: data, problem, again, busy, refused, apply },
    ready: isNew && isThere && data.ok && data.files.length > 0 && !off,
  };
}

// ---- what was undone here ----------------------------------------------------------------------

export interface Undone {
  /** What the undo was recorded as. */
  episode: number;
  /** Something of the set was left as it is. */
  isPart: boolean;
}

/** The last undo of a set, by the project and the set, as long as the window is open. */
const useUndone = create<Record<string, Undone>>(() => ({}));

export const useUndoOf = (set: string): Undone | null => {
  const project = useRecorded((recorded) => recorded.project);
  return useUndone((all) => all[`${project} ${set}`] ?? null);
};

export function keepUndo(set: string, undone: Undone | null): void {
  const key = `${useRecorded.getState().project} ${set}`;
  const { [key]: _, ...others } = useUndone.getState();
  useUndone.setState(undone === null ? others : { ...others, [key]: undone }, true);
}

/** The undos an agent was told of, by the project and the undo. */
const useToldOf = create<Record<string, true>>(() => ({}));

export const useTold = (undo: string): boolean => {
  const project = useRecorded((recorded) => recorded.project);
  return useToldOf((all) => all[`${project} ${undo}`] === true);
};

export const keepTold = (undo: string): void =>
  useToldOf.setState({ [`${useRecorded.getState().project} ${undo}`]: true });
