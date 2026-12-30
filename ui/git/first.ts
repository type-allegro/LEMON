// The repository of a folder that has none, and its first commit (`git.look` and `git.init`).
import { useEffect, useRef, useState } from "react";
import type { GitLook } from "../../shared/app.ts";
import { announce } from "../base/Announcer.tsx";
import { t } from "../l10n/index.ts";
import { useLoaded } from "../state/loaded.ts";
import { useDeed } from "./deed.ts";
import { useWho } from "./who.tsx";

/** What the first commit takes, and what stays out of it. */
export interface Taken {
  files: number;
  bytes: number;
  /** The bytes are at most these: nobody knows how large a file is that is left out for its name. */
  isMost: boolean;
  /** As many files more than the host takes. */
  over: number;
  /** What goes into `.gitignore`. */
  ignore: string[];
}

/** `kept`: the folders and files the person took the tick from. */
export function takenOf(look: GitLook, kept: ReadonlySet<string>): Taken {
  const folders = look.folders.filter(({ name }) => !kept.has(name));
  const secrets = look.secrets.filter((path) => !kept.has(path));
  const sum = (what: "files" | "bytes") => folders.reduce((all, folder) => all + folder[what], 0);
  const files = Math.max(0, look.files - sum("files") - secrets.length);
  return {
    files,
    bytes: Math.max(0, look.bytes - sum("bytes")),
    isMost: secrets.length > 0,
    over: Math.max(0, files - look.most),
    ignore: [...folders.map(({ name }) => name), ...secrets],
  };
}

export function useFirst(root: string, onDone: (commit: string) => void) {
  const asked = useLoaded("git.look", { root });
  // What it said once does not count when it is refused now, as in a folder that has a commit by now.
  const look = asked.problem ? null : asked.data;
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const who = useWho(root, look);
  const deed = useDeed(`git.init:${root}`, "git.init");
  const { answer, isNew, busy, isReady, refused } = deed;
  const made = isNew ? answer : null;
  const taken = look && takenOf(look, kept);

  // Whoever closed the card does not hear of it any more.
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (made) done.current(made.commit);
  }, [made]);

  const off = !isReady || who.isMissing;
  async function press(): Promise<void> {
    if (busy || off || taken === null || taken.over > 0) return;
    const { ignore } = taken;
    const params = { root, ignore, ...who.given };
    const outcome = await deed.press(params, () => announce(t("git.init.made")));
    if (outcome === "refused") asked.again();
  }
  function keep(name: string, isKept: boolean): void {
    const next = new Set(kept);
    if (isKept) next.add(name);
    else next.delete(name);
    setKept(next);
  }
  return {
    ...{ asked, look, taken, kept, keep, who, made, busy, off, refused, press },
    /** There was a repository, and only its first commit is missing or was made. */
    isEmpty: asked.data?.repository === "empty",
  };
}
