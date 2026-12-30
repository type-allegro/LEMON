// Who works in the folder that has a branch checked out (`worktree` of `Branch`).
import type { Branch } from "../../shared/app.ts";
import { nameFrom } from "../pro/data/names.ts";
import { useData } from "../state/data.ts";
import { keyOf } from "../state/far.ts";
import { usePlace } from "../where/index.ts";
import { useAsked, useRunNews } from "./folder.ts";

/** The states of a Run in which no agent of it works. Its copy stays until it is applied or discarded. */
const RESTS: ReadonlySet<string> = new Set([
  ...["approved", "rejected", "cancelled", "superseded"],
  ...["verified", "blocked", "interrupted"],
]);

export interface Works {
  /** The title of the conversation or of the Run; null while nobody knows it. */
  title: string | null;
}

/** Null when no agent works there, as far as the host knows. */
export function useWorks(project: string, worktree: Branch["worktree"]): Works | null {
  // git names them as its own host does, and the lists of the window have those of another one by keys.
  const place = usePlace(project);
  const keyed = (id: string | null = null) => (id === null ? null : keyOf(place, id));
  const [call, run] = [keyed(worktree?.call), keyed(worktree?.run)];
  const title = useData(({ calls }) => calls.find(({ id }) => id === call)?.title ?? null);
  const changed = useRunNews(project);
  // The other parts of the timeline ask the same, and it is one question for all of them.
  const params = run === null ? null : { workspace: project };
  const asked = useAsked(project, "coderun.list", params, { changed });
  const known = asked.data?.runs.find(({ id }) => id === run);
  // A conversation is named only while its agent has a turn. The host names a Run for as long as its
  // copy is there, so one that is not known counts as at work.
  if (call === null && (run === null || (known && RESTS.has(known.state)))) return null;
  const words = title ?? known?.title ?? null;
  return { title: words === null ? null : nameFrom(words) };
}
