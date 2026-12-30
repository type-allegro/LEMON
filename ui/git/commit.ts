// The commit of some files of a project (`git.commit`): its message, what differs, and what came of it.
import { useCallback, useState } from "react";
import { create } from "zustand";
import type { GitStatus } from "../../shared/app.ts";
import { announce } from "../base/Announcer.tsx";
import { t } from "../l10n/index.ts";
import { useDeed } from "./deed.ts";
import { tellChanged, useStatus } from "./status.ts";
import { useWho } from "./who.tsx";

/** The messages the person changed. An empty one stays empty, so it is no message of ui/state/view.ts. */
const useMessages = create<Record<string, string>>(() => ({}));

/** A commit by its short name. */
export const shortOf = (commit: string): string => commit.slice(0, 7);

/**
 * A number that changes with the set. An agent that is at work adds files to a set, and that is the same
 * one: a set is another one when it has another title or none of the files of before.
 */
export function useSet(project: string, files: readonly string[], title: string): number {
  const about = JSON.stringify([project, title]);
  const [set, setSet] = useState({ number: 0, about, files });
  if (set.about === about && set.files.join("\n") === files.join("\n")) return set.number;
  const isSame = set.about === about && files.some((path) => set.files.includes(path));
  const now = { number: set.number + (isSame ? 0 : 1), about, files };
  setSet(now);
  return now.number;
}

export function useCommit(project: string, files: readonly string[], title: string) {
  // The files of a set can grow while the message is written, so it is kept without them.
  const kept = `${project}\n${title}`;
  const message = useMessages((all) => all[kept]) ?? title;
  const type = useCallback((text: string) => useMessages.setState({ [kept]: text }), [kept]);
  const known = useStatus(project, files);
  const { status } = known;
  // The last answer holds the fields where they are while git is asked again. Nothing else of it is said.
  const [last, setLast] = useState<GitStatus | null>(null);
  if (status !== null && status !== last) setLast(status);
  const held = known.problem ? null : (status ?? last);
  const who = useWho(project, held);
  // A set that grows keeps the name it began with, and what came of its commit.
  const [name] = useState(`git.commit:${project}:${JSON.stringify(files)}`);
  const deed = useDeed(name, "git.commit", project);
  const { answer, isNew, busy, isReady } = deed;

  const count = status === null ? 0 : status.files.length + status.more;
  // A commit of before counts for as long as nothing differs since.
  const made = answer !== null && (isNew || count === 0) ? answer : null;
  const stopped = status?.refused.commit ?? null;
  const off = !isReady || status === null || message.trim() === "" || who.isMissing;

  async function press(): Promise<void> {
    if (busy || off || count === 0 || stopped !== null) return;
    const asked = { project, message: message.trim(), files: [...files], ...who.given };
    const outcome = await deed.press(asked, ({ commit }) => {
      useMessages.setState(({ [kept]: _sent, ...others }) => others, true);
      setLast(null);
      tellChanged(project, "commits");
      announce(t("git.commit.done", { commit: shortOf(commit) }));
    });
    // What was refused may stand otherwise than the box knew.
    if (outcome === "refused") known.again();
  }
  return {
    ...{ known, status, count, made, stopped, message, type, who, busy, off, press },
    /** The message has its field. */
    isWriting: held !== null && held.files.length + held.more > 0,
    refused: deed.refused,
  };
}
