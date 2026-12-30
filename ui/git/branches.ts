// The branches of a project that have commits which the checked-out one lacks (docs/inside.md section
// 9.1): the list with `Fetch`, what applying one would do, and applying it.
import { useState } from "react";
import { create } from "zustand";
import type { Branch, BranchApplied, BranchPreview } from "../../shared/app.ts";
import { announce } from "../base/Announcer.tsx";
import { t } from "../l10n/index.ts";
import { useData } from "../state/data.ts";
import { isFarKey } from "../state/far.ts";
import { useDeed } from "./deed.ts";
import { useAsked, useNews } from "./folder.ts";
import { tellChanged, useStatus } from "./status.ts";
import { useWho } from "./who.tsx";

const NO_FILES = [] as const;

/** The branch whose preview is open, by its project: it is open again when the list is there again. */
const useOpen = create<Record<string, string | null>>(() => ({}));

/** A branch that was applied, which the list of the host does not have any more. */
export interface Came {
  row: Branch;
  said: BranchApplied;
  /** Its place in the list before. */
  at: number;
}
export type Entry = { row: Branch; said: BranchApplied | null };

/**
 * The branches with those that were applied here, each where it stood. One that has a new commit since
 * can be applied again, and so stands as the host tells it.
 */
export function entriesOf(branches: readonly Branch[], came: readonly Came[]): Entry[] {
  const isSame = (one: Branch, other: Branch) =>
    one.name === other.name && one.commit === other.commit;
  const entries: Entry[] = branches
    .filter((row) => !came.some((one) => isSame(one.row, row)))
    .map((row) => ({ row, said: null }));
  for (const { row, said, at } of came.toSorted((a, b) => a.at - b.at))
    if (!entries.some((entry) => entry.row.name === row.name))
      entries.splice(Math.min(at, entries.length), 0, { row, said });
  return entries;
}

/** What came of applying a branch, in one sentence. */
export const appliedText = ({ how, commits, into }: BranchApplied): string =>
  t(how === "forward" ? "git.apply.forward" : "git.came", { count: commits, into });

export function useBranches(project: string) {
  const known = useStatus(project, NO_FILES);
  const news = useNews(project);
  // Who works on a branch changes with the turns of the agents and with the Runs. Those of a paired
  // computer are in its news.
  const work = useData(({ calls, runs }) =>
    isFarKey(project) ? "" : [runs, ...calls.map(({ id, state }) => `${id} ${state}`)].join("\n"),
  );
  const asked = useAsked(project, "git.branches", { project }, { changed: `${news} ${work}` });
  const fetching = useDeed(`git.fetch:${project}`, "git.fetch", project);
  const applying = useDeed(`branch.apply:${project}`, "branch.apply", project);
  const [came, setCame] = useState<Came[]>([]);
  const open = useOpen((all) => all[project] ?? null);
  const { data } = asked;
  const { isReady } = applying;

  /** The list and the line of the push say what git says now. */
  const tell = () => {
    tellChanged(project, "pushes");
    asked.again();
  };
  async function fetch(): Promise<void> {
    if (fetching.busy || applying.busy || !isReady) return;
    const outcome = await fetching.press({ project }, (answer) => {
      tell();
      announce(t("git.fetch.done", { count: answer.changed }));
    });
    // The time of the last one is not the same any more.
    if (outcome === "refused") asked.again();
  }
  /** Opens the preview of a branch, and closes the one that is open. */
  function toggle(name: string): void {
    if (applying.busy) return;
    // What was refused was about the preview that closes.
    applying.forget();
    useOpen.setState({ [project]: open === name ? null : name });
  }
  /** `preview`: what the person saw. The host refuses it when a branch is at another commit now. */
  async function apply(
    row: Branch,
    preview: BranchPreview,
    who: { name?: string; email?: string },
  ): Promise<boolean> {
    if (applying.busy || !isReady) return false;
    const { branch, digest } = preview;
    const at = entriesOf(data?.branches ?? [], came).findIndex((one) => one.row.name === row.name);
    const outcome = await applying.press({ project, branch, digest, ...who }, (said) => {
      setCame((before) => [
        ...before.filter((one) => one.row.name !== row.name),
        { row, said, at },
      ]);
      useOpen.setState({ [project]: null });
      tell();
      announce(appliedText(said));
    });
    if (outcome === "refused") known.again();
    return outcome === "refused";
  }
  const entries = entriesOf(data?.branches ?? [], came);
  return {
    ...{ known, asked, data, entries, isReady, fetch, toggle, apply },
    /** The name of the one whose preview is open. */
    open,
    fetching: {
      ...{ busy: fetching.busy, refused: fetching.refused },
      /** How many branches the last one changed, when it was asked for here. */
      changed: fetching.isNew && !fetching.busy ? (fetching.answer?.changed ?? null) : null,
      /** When git asked a remote last. The answer of `Fetch` is newer than the list it stands on. */
      at: Math.max(data?.fetched ?? 0, fetching.answer?.fetched ?? 0) || null,
    },
    applying: {
      ...{ busy: applying.busy, refused: applying.refused, problem: applying.problem },
      /** The one that was applied here last. */
      last: came.at(-1)?.row.name ?? null,
    },
  };
}
export type Branches = ReturnType<typeof useBranches>;

/** The refusals that the card of a branch says in its own way. */
const [IDENTITY, CONFLICTS, MOVED] = [
  "branch.refused.identity",
  "branch.refused.conflicts",
  "branch.refused.moved",
];

/** What applying `row` would do, and all that stands between that and the button. */
export function usePreview(project: string, row: Branch, list: Branches) {
  const { known, applying, isReady } = list;
  const asked = useAsked(project, "branch.preview", { project, branch: row.name });
  const { data, again } = asked;
  const problem = applying.problem;
  /** The preview that was sent last. After its refusal another one is on its way. */
  const [sent, setSent] = useState<BranchPreview | null>(null);
  const isOld = data !== null && data === sent && problem !== null;
  const { status } = known;

  const refused = data?.refused ?? null;
  const isNameless = problem?.code === IDENTITY || refused?.code === IDENTITY;
  const isKnown = Boolean(status?.name && status.email);
  const who = useWho(
    project,
    isNameless
      ? // What git was said to know was not enough for it.
        ((isKnown ? null : status) ?? { name: null, email: null })
      : data?.how === "merge" && status
        ? status
        : null,
  );
  const paths = String(problem?.args?.paths ?? "");
  const conflicts =
    data && data.conflicts.length > 0
      ? data.conflicts
      : problem?.code === CONFLICTS && !isOld
        ? [paths].filter(Boolean)
        : null;
  /** Why the button is off, where no field and no card says it. */
  const stopped =
    refused && refused.code !== IDENTITY && refused.code !== CONFLICTS ? refused : null;
  const isWaiting = applying.busy || asked.asking || isOld;

  async function apply(): Promise<void> {
    if (data === null || isWaiting || stopped || who.isMissing) return;
    setSent(data);
    if (await list.apply(row, data, who.given)) again();
  }
  return {
    ...{ asked, data, who, stopped, apply, isReady },
    /** The files of a conflict, null without one. */
    conflicts,
    /** Nothing can be sent before an answer has come. */
    isWaiting,
    isBusy: applying.busy,
    /** One of the branches changed after the person saw the preview, and this is another one. */
    isMoved: problem?.code === MOVED && !isOld,
    refused:
      problem && !stopped && ![IDENTITY, CONFLICTS, MOVED].includes(problem.code ?? "")
        ? applying.refused
        : null,
  };
}
