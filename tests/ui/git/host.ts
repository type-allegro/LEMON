// A host that has only what the parts of git ask for, and answers as the real one does (host/src/app/git
// and host/src/app/checks.rs). Every state of the page is a project of its own. It runs in the page.
import type {
  AppMethods,
  Branches,
  BranchPreview,
  GitFile,
  GitLook,
  GitStatus,
} from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import type { Coded } from "../../../shared/journal.ts";
import type { Reply } from "../../../shared/bridge.ts";

/** What git knows of one project. */
export interface Place {
  /** What `git.status` says. `target.ahead` counts up with a commit and is 0 after a push. */
  status: GitStatus;
  look: GitLook | null;
  /** The next answers of a method, before it does what it does: a refusal, or none until `release`. */
  next: Partial<Record<string, (Coded | "wait")[]>>;
  /** What an agent writes again while the next commit is made. */
  meanwhile?: GitFile[];
  /** What `git.branches` says. A branch that was applied is gone from it. */
  branches: Branches;
  /** What `git.fetch` brings: so many branches changed, and the list is this one then. */
  fetch: { changed: number; at: number; branches?: Branches["branches"] };
  /**
   * What a branch would do, by its name. Of several the next one counts once the one before it was
   * asked for: the branch moves while the person reads.
   */
  previews: Record<string, BranchPreview[]>;
  /** What a pull brings: so many commits, or the files in which both sides changed the same lines. */
  pull: { commits: number; conflicts?: string[] };
  /** The Runs of the project, by what a branch says of one. */
  runs: Pick<CodeRun, "id" | "title" | "state">[];
}
type Method =
  | "git.status"
  | "git.commit"
  | "git.push"
  | "git.look"
  | "git.init"
  | "git.branches"
  | "git.fetch"
  | "git.pull"
  | "branch.preview"
  | "branch.apply"
  | "app.checks";
type Asked<M extends Method> = AppMethods[M]["params"];
type Answer<M extends Method> = AppMethods[M]["result"];

declare global {
  interface Window {
    gitPlaces: Record<string, Place>;
    /** Answers what waits. */
    release: () => void;
  }
}

const SHA = "4f9b4dd8c21e7a90b35d6f1e08a7c3b2d9e4f610";
const refusal = (code: string, text: string, args = {}): Coded => ({ code, args, text });
/** The host names the first of them in one text. */
const conflicting = (branch: string, into: string, files: readonly string[]) =>
  refusal("branch.refused.conflicts", "The two conflict.", {
    ...{ branch, into },
    paths: files.slice(0, 5).join(", ") + (files.length > 5 ? ", …" : ""),
  });
const unnamed = () => refusal("branch.refused.identity", "git has no name for a merge commit.");

/** The place of a project, or of its folder. */
const placeOf = (id: string) => {
  const place = window.gitPlaces[id.split("/").at(-1)!];
  if (!place) throw new Error(`No place ${id}`);
  return place;
};
const nameless = ({ status }: Place, given: { name?: string; email?: string }) => {
  if ((given.name ?? status.name) && (given.email ?? status.email)) {
    status.name ??= given.name ?? null;
    status.email ??= given.email ?? null;
    return null;
  }
  return refusal("git.refused.identity", "git has no name and e-mail for a commit here.");
};

const does: { [M in Method]: (asked: Asked<M>) => Answer<M> | Coded } = {
  "git.status": ({ project, files }) => {
    const { status } = placeOf(project);
    if (files === undefined) return status;
    const differs = status.files.filter(({ path }) => files.includes(path));
    return { ...status, files: differs, more: files.length > 0 ? status.more : 0 };
  },
  "git.commit": ({ project, files, message, ...given }) => {
    const place = placeOf(project);
    const { status } = place;
    if (message.trim() === "") return refusal("git.refused.message", "Write a message.");
    const no = nameless(place, given);
    if (no) return no;
    const isIn = ({ path }: GitFile) => files.includes(path);
    const taken = status.files.filter(isIn);
    if (taken.length === 0) return refusal("git.refused.same", "None of these files differs.");
    status.files = [...status.files.filter((file) => !isIn(file)), ...(place.meanwhile ?? [])];
    delete place.meanwhile;
    status.more = 0;
    if (status.target) status.target.ahead += 1;
    return { commit: SHA, files: taken };
  },
  "git.push": ({ project, remote: chosen }) => {
    const { status } = placeOf(project);
    const { target, refused, remotes = [], branch: own } = status;
    if (!target) {
      if (chosen === undefined || !remotes.includes(chosen)) return refused.push!;
      // It follows its branch there from now on.
      const to = { remote: chosen, branch: own! };
      status.target = { ...to, follows: true, ahead: 0, behind: 0 };
      status.remotes = [];
      return { ...to, commits: 2 };
    }
    const { remote, branch, ahead } = target;
    Object.assign(target, { ahead: 0, follows: true });
    return { remote, branch, commits: ahead };
  },
  "git.pull": ({ project, remote: chosen, ...given }) => {
    const place = placeOf(project);
    const { target, refused, branch: into } = place.status;
    const remote = target?.remote ?? chosen;
    if (remote === undefined) return refused.push!;
    const branch = `${remote}/${target?.branch ?? into}`;
    const { commits, conflicts = [] } = place.pull;
    if (conflicts.length > 0) {
      // It has asked the remote by then, so git knows how many there are.
      if (target) target.behind = commits;
      return conflicting(branch, into!, conflicts);
    }
    const isMerge = target === null || target.ahead > 0;
    if (commits > 0 && isMerge && nameless(place, given)) return unnamed();
    if (target) {
      target.behind = 0;
      if (commits > 0 && isMerge) target.ahead += 1;
    }
    const how = commits === 0 ? "none" : isMerge ? "merge" : "forward";
    return { branch, into: into!, how, commit: SHA, commits, files: [], moreFiles: 0 };
  },
  "git.branches": ({ project }) => placeOf(project).branches,
  "git.fetch": ({ project }) => {
    const { branches, fetch } = placeOf(project);
    branches.fetched = fetch.at;
    if (fetch.branches) branches.branches = fetch.branches;
    return { fetched: fetch.at, changed: fetch.changed };
  },
  "branch.preview": ({ project, branch }) => {
    const place = placeOf(project);
    const all = place.previews[branch];
    const now = all?.[0];
    if (!now) return refusal("branch.refused.unknown", "No such branch.", { branch });
    if (all.length > 1) all.shift();
    const { name, email } = place.status;
    const refused =
      now.conflicts.length > 0
        ? conflicting(branch, now.into, now.conflicts)
        : now.how === "merge" && !(name && email)
          ? unnamed()
          : null;
    return { ...now, refused: now.refused ?? refused };
  },
  "branch.apply": ({ project, branch, digest, ...given }) => {
    const place = placeOf(project);
    const now = place.previews[branch]?.[0];
    if (!now) return refusal("branch.refused.unknown", "No such branch.", { branch });
    const { into, how, conflicts, files, moreFiles } = now;
    if (now.digest !== digest)
      return refusal("branch.refused.moved", "One of them changed.", { branch, into });
    if (conflicts.length > 0) return conflicting(branch, into, conflicts);
    if (now.refused) return now.refused;
    if (how === "merge" && nameless(place, given)) return unnamed();
    const { branches, status } = place;
    branches.branches = branches.branches.filter(({ name }) => name !== branch);
    const commits = now.commits.length + now.moreCommits;
    if (status.target) status.target.ahead += commits + (how === "merge" ? 1 : 0);
    return { branch, into, how, commit: SHA, commits, files, moreFiles };
  },
  "git.look": ({ root }) => placeOf(root).look!,
  "git.init": ({ root, ignore, ...given }) => {
    const place = placeOf(root);
    const no = nameless(place, given);
    if (no) return no;
    const look = place.look!;
    const out = look.folders.filter(({ name }) => ignore.includes(name));
    const secrets = look.secrets.filter((path) => ignore.includes(path));
    const files = look.files - out.reduce((all, one) => all + one.files, secrets.length);
    // `.gitignore` is one of the files then.
    return { commit: SHA, branch: "main", files: files + (ignore.length > 0 ? 1 : 0) };
  },
  "app.checks": ({ project, command }) => {
    const { state, far } = window.harness.sample;
    const there = far?.computers.map((one) => one.state) ?? [];
    const all = [state, ...there].flatMap(({ projects }) => projects ?? []);
    const told = all.find(({ id }) => id === project)!;
    if (command.length > 2000 || /[\n\r]/.test(command))
      return refusal(
        "check.refused.command",
        "Give the check command on one line, at most 2,000 characters.",
      );
    told.checks = { ...told.checks, set: command.trim() || null };
    return told.checks;
  },
};

/** Puts this host in the place of the made-up one, for its own methods. */
export function installGit(): void {
  const { call } = window.lemonade;
  const waiting: (() => void)[] = [];
  window.release = () => waiting.splice(0).forEach((go) => go());
  /** The answers by the change they were asked under: the same change is done once. */
  const kept = new Map<string, Reply>();
  window.lemonade.call = async (method, params, options) => {
    const computer = options?.computer;
    const there = window.harness.sample.far?.computers.find((one) => one.computer.ref === computer);
    // Nothing reaches a paired computer that is away.
    if (there && there.computer.state !== "connected") return call(method, params, options);
    const workspace = params.workspace as string;
    const runs = window.gitPlaces[workspace]?.runs;
    if (method === "coderun.list" && runs) {
      const whole = runs.map((run) => ({ workspace, successor: null, agents: [], ...run }));
      return { ok: true, result: { runs: whole } };
    }
    if (!(method in does)) return call(method, params, options);
    const own = method as Method;
    const asked = structuredClone(params);
    window.harness.log.push({ kind: "call", method, params: asked, ...(computer && { computer }) });
    await Promise.resolve();
    const change = params.change as string | undefined;
    const id = (params.project ?? params.root) as string;
    let next = placeOf(id).next[method]?.shift();
    if (next === "wait") {
      await new Promise<void>((go) => waiting.push(go));
      next = undefined;
    }
    const before = change === undefined ? undefined : kept.get(change);
    if (before) return before;
    const said = next ?? (does[own] as (asked: unknown) => object)(params);
    if ("code" in said) {
      const { code, args, text } = said as Coded;
      return { ok: false, error: { kind: "invalid", message: text, code, args } };
    }
    const reply = { ok: true, result: structuredClone(said) } as const;
    if (change !== undefined) kept.set(change, reply);
    return reply;
  };
}
