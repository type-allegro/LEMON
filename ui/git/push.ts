// The push of the branch of a project (`git.push`), which is asked about once (docs/inside.md 1), and
// what can stand before it: the commits of the remote that have to come in first (`git.pull`), and the
// choice of a remote for a branch that follows none (docs/inside.md 7 and 9.1).
import { useRef, useState } from "react";
import type { BranchApplied, GitTarget } from "../../shared/app.ts";
import { announce } from "../base/Announcer.tsx";
import { t } from "../l10n/index.ts";
import { PRESS_MS } from "../state/decide.ts";
import { hostReady } from "../state/shell.ts";
import { useClash } from "./clash.ts";
import { useDeed, type Outcome } from "./deed.ts";
import { tellChanged, useStatus } from "./status.ts";
import { useWho } from "./who.tsx";

const NO_FILES = [] as const;
const NO_REMOTES: readonly string[] = [];

/** A branch of a remote as git writes it. */
export const nameOf = ({ remote, branch }: { remote: string; branch: string }): string =>
  `${remote}/${branch}`;

/**
 * How the line stands. `nowhere`: a push has no place to go to. `choose`: the person says which remote.
 * `nothing`: the remote has all commits. `behind`: it has some that are not here, also while they come
 * in and while the push after them runs. `clash`: they conflict. `ready`: the button. `asks`: the
 * question, also while the push runs.
 */
export type Form =
  "unknown" | "nowhere" | "choose" | "nothing" | "behind" | "clash" | "ready" | "asks" | "pushed";

/** Where a push goes. `ahead` null: the branch follows none, so nobody counted its commits. */
interface Place extends Pick<GitTarget, "remote" | "branch" | "behind"> {
  ahead: number | null;
}
/** A pull with the push after it, from the press to the end. */
interface Chain {
  at: "pull" | "push";
  target: Place;
  into: string;
}

/** How often the second half of a press is tried, and after how long again. */
const [TRIES, TRY_MS] = [40, 50];

/**
 * Two decisions within a moment are a double click (ui/state/decide.ts), and the second one does not
 * count. A pull can be quicker than that, and the push after it is no press.
 */
async function sendNext(send: () => Promise<Outcome>): Promise<Outcome> {
  for (let left = TRIES; ; left -= 1) {
    const outcome = await send();
    if (outcome !== "unsent" || left === 0 || !hostReady()) return outcome;
    await new Promise((go) => setTimeout(go, TRY_MS));
  }
}

/** What came in, in the words of the line. */
export const cameText = ({ commits, into }: BranchApplied): string =>
  t("git.came", { count: commits, into });

export function usePush(project: string) {
  const known = useStatus(project, NO_FILES);
  const deed = useDeed(`git.push:${project}`, "git.push", project);
  const pull = useDeed(`git.pull:${project}`, "git.pull", project);
  const { answer, isNew, isReady } = deed;
  const [isAsking, setAsking] = useState(false);
  const [chain, setChain] = useState<Chain | null>(null);
  const [came, setCame] = useState<BranchApplied | null>(null);
  /** The push after that pull went: what came in is said with what it pushed, and no longer. */
  const [isSent, setSent] = useState(false);
  const [chosen, choose] = useState<string | null>(null);
  const opened = useRef(0);
  const { status } = known;
  const pushed = isNew ? answer : null;
  const clash = useClash(project, pull.problem);

  // Empty where the branch follows one. A remote that is gone meanwhile is chosen no more.
  const remotes = status?.target ? NO_REMOTES : (status?.remotes ?? NO_REMOTES);
  const remote = chosen !== null && remotes.includes(chosen) ? chosen : (remotes[0] ?? null);
  /** What the host needs to know of a branch that follows none. */
  const to = remote === null ? {} : { remote };

  /** The remote refused a push for its newer commits. Nobody asked it since, so they have no number. */
  const refusal = deed.problem?.code === "git.refused.remoteAhead" ? deed.problem.args : undefined;
  const isRefused = refusal !== undefined && (remote === null || refusal.remote === remote);
  const place: Place | null =
    remote !== null && isRefused
      ? { remote, branch: String(refusal.branch), ahead: null, behind: 0 }
      : (status?.target ?? null);
  const target = chain?.target ?? place;
  const into = chain?.into ?? status?.branch ?? "";
  const isNameless = pull.problem?.code === "branch.refused.identity";
  // Without a commit of its own the branch only moves forward, and nobody has to sign for that. Where
  // nobody counted them, the host says when it needs a name.
  const isMerge = target !== null && target.ahead !== null && target.ahead > 0;
  const who = useWho(
    project,
    isNameless ? { name: null, email: null } : isMerge && status ? status : null,
  );

  function formOf(): Form {
    if (chain !== null || pull.busy) return target ? "behind" : "unknown";
    if (clash !== null) return "clash";
    const now = status?.target ?? null;
    // What was pushed stays there until something else can be.
    if (pushed && !(now && (now.ahead > 0 || now.behind > 0))) return "pushed";
    if (status === null) return "unknown";
    if (now === null) return remote === null ? "nowhere" : isRefused ? "behind" : "choose";
    if (deed.busy) return "asks";
    if (now.behind > 0 || (isRefused && now.ahead > 0)) return "behind";
    if (now.ahead === 0) return "nothing";
    return isAsking ? "asks" : "ready";
  }
  const form = formOf();
  const busy = chain !== null || pull.busy || deed.busy;

  function ask(): void {
    opened.current = performance.now();
    deed.forget();
    setCame(null);
    setAsking(true);
  }
  const send = (): Promise<Outcome> =>
    deed.press({ project, ...to }, (went) => {
      tellChanged(project, "pushes");
      if (went.commits > 0) announce(t("git.push.done", { target: nameOf(went) }));
    });

  async function push(): Promise<void> {
    // The second press of a double click is no answer: nobody has read the question yet.
    if (busy || !isReady || performance.now() - opened.current < PRESS_MS) return;
    const outcome = await send();
    if (outcome !== "unsent") setAsking(false);
    if (outcome === "refused") known.again();
  }
  /** The branch goes to the chosen remote and follows its branch there from then on. */
  async function pushTo(): Promise<void> {
    if (busy || !isReady || remote === null) return;
    setCame(null);
    if ((await send()) === "refused") known.again();
  }
  /** Brings the commits of the remote in, and pushes once they are there. */
  async function pullAndPush(): Promise<void> {
    if (busy || !isReady || target === null || who.isMissing) return;
    const both = { target, into };
    setCame(null);
    setSent(false);
    setAsking(false);
    setChain({ at: "pull", ...both });
    const pulled = await pull.press({ project, ...to, ...who.given }, (applied) => {
      setCame(applied.commits > 0 ? applied : null);
      if (applied.commits > 0) announce(cameText(applied));
    });
    if (pulled === "taken") {
      deed.forget();
      setChain({ at: "push", ...both });
      // The commits are in the folder whatever came of the push.
      if ((await sendNext(() => send())) === "taken") setSent(true);
      else known.again();
    } else if (pulled === "refused") known.again();
    setChain(null);
  }

  /** Why the last thing was not done, where the form does not say it in its own way. */
  function refusedOf(): string | null {
    if (form === "behind") return isNameless || chain !== null ? null : pull.refused;
    return form === "ready" || form === "choose" ? deed.refused : null;
  }
  return {
    ...{ known, status, target: status?.target ?? null, place: target, into, pushed, form, busy },
    ...{ isReady, ask, push },
    ...{ remotes, remote, choose, pushTo },
    ...{ pullAndPush, came: isSent && form !== "pushed" ? null : came, clash, who },
    /** What a pull with its push is at. */
    step: chain?.at ?? (pull.busy ? ("pull" as const) : null),
    /** How many commits of the remote are not here; null while nobody has counted them. */
    behind: target !== null && target.behind > 0 ? target.behind : null,
    refused: refusedOf(),
    cancel: () => setAsking(false),
  };
}
