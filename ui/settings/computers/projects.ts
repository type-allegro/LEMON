// What the page says of the projects of this computer and what the paired ones have of them
// (docs/desktop.md section 14.13): where the plan of each lives, and which one stays when there are two.
import { create } from "zustand";
import type { Far, Project } from "../../../shared/app.ts";
import type { Computer } from "../../../shared/bridge.ts";
import type { Plan } from "../../../shared/plan.ts";
import { announce } from "../../base/index.ts";
import type { Problem } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import {
  askAt,
  counts,
  placeAt,
  readPlan,
  useFar,
  type FarState,
  type Place,
} from "../../state/far.ts";
import { open } from "../../state/loaded.ts";
import { useShell } from "../../state/shell.ts";

/** What one paired computer has of a project here. */
export interface Line {
  /** One of its own for each project and each computer. */
  key: string;
  computer: Far;
  /** `unread`: nothing was read of this computer, so nothing is known of it. */
  has: "unread" | "nothing" | "project";
  /** Null while it is connected. While it is away, when this was read. */
  away: number | null;
  /** Where the plan is. Null without one, and until both computers were asked. */
  plan: "here" | "there" | "both" | null;
  /** The plan here that counts. */
  own: Plan | null;
  /** The plans there that count: a repository can have several folders. */
  theirs: readonly { place: Place; plan: Plan }[];
}
export interface Row {
  project: Project;
  lines: Line[];
}

/** The projects that are the same on another computer have a repository. */
const withRepository = (projects: readonly Project[]) => projects.filter(({ repo }) => repo);

/** The projects of a list that a paired computer has too. */
export function sharedOf(projects: readonly Project[], far: Pick<FarState, "projects">): Project[] {
  const there = new Set(far.projects.map(({ project }) => project.repo));
  return withRepository(projects).filter(({ repo }) => there.has(repo));
}

/** By name, so that no row moves while conversations call. `plans`: those here, null until known. */
export function rowsOf(
  projects: readonly Project[],
  computers: readonly Computer[],
  far: Pick<FarState, "computers">,
  plans: Readonly<Record<string, Plan | null>> | null,
): Row[] {
  const lineOf = (project: Project, { ref, name, state }: Computer): Line => {
    const read = far.computers[ref];
    const same = read?.projects.filter(({ repo }) => repo === project.repo) ?? [];
    const theirs = same.flatMap(({ id }) => {
      const plan = read?.plans[id];
      return plan && counts(plan) ? [{ place: placeAt(ref, id, far), plan }] : [];
    });
    const here = plans?.[project.id] ?? null;
    const own = counts(here) ? here : null;
    const isKnown = plans !== null && same.every(({ id }) => read?.plans[id] !== undefined);
    const [isHere, isThere] = [own !== null, theirs.length > 0];
    return {
      key: `${project.id} ${ref}`,
      computer: { computer: ref, name },
      has: !read ? "unread" : same.length > 0 ? "project" : "nothing",
      away: read && state !== "connected" ? read.at : null,
      plan:
        !isKnown || same.length === 0
          ? null
          : isHere && isThere
            ? "both"
            : isHere
              ? "here"
              : isThere
                ? "there"
                : null,
      own,
      theirs,
    };
  };
  return withRepository(projects)
    .toSorted((a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root))
    .map((project) => ({ project, lines: computers.map((one) => lineOf(project, one)) }));
}

// ---- reading the plans there ----------------------------------------------------------------

/** News come many times a second while agents work. A computer is asked for its plans this often. */
const PAUSE_MS = 1000;
/** The main process lets 20 questions a second through to a computer. Half of them are left to others. */
const EACH_MS = 100;

/**
 * Reads the plans of the projects that both computers have, for as long as the page is open: at the
 * start and at each news of a computer, one question after the other.
 */
export function followPlans(): () => void {
  let isOver = false;
  /** By computer, the number of its answer whose plans were read, by project. */
  const known = new Map<string, Map<string, number>>();
  /** What a computer had said when it did not say its plans. It is asked again once it says more. */
  const failed = new Map<string, unknown>();
  const busy = new Set<string>();
  const waits = new Set<ReturnType<typeof setTimeout>>();

  const dueOf = (ref: string): { place: Place; seq: number }[] => {
    const { projects, computers } = useFar.getState();
    const seq = computers[ref]?.seq;
    if (seq === undefined || failed.get(ref) === computers[ref]) return [];
    const here = new Set(withRepository(useData.getState().projects).map(({ repo }) => repo));
    return projects
      .filter(
        ({ project, place }) =>
          place.computer === ref &&
          place.away === null &&
          here.has(project.repo) &&
          known.get(ref)?.get(project.id) !== seq,
      )
      .map(({ place }) => ({ place, seq }));
  };
  const read = async (ref: string) => {
    if (busy.has(ref) || isOver) return;
    const due = dueOf(ref);
    if (due.length === 0) return;
    busy.add(ref);
    for (const { place, seq } of due) {
      if (isOver) break;
      if (!(await readPlan(place))) {
        failed.set(ref, useFar.getState().computers[ref]);
        break;
      }
      const seen = known.get(ref) ?? new Map<string, number>();
      known.set(ref, seen.set(place.project, seq));
    }
    const wait = setTimeout(
      () => {
        waits.delete(wait);
        busy.delete(ref);
        void read(ref);
      },
      Math.max(PAUSE_MS, due.length * EACH_MS),
    );
    if (isOver) clearTimeout(wait);
    else waits.add(wait);
  };
  const look = () => {
    for (const { ref } of useShell.getState().computers) void read(ref);
  };
  const stops = [
    useFar.subscribe((now, before) => {
      if (now.computers !== before.computers) look();
    }),
    useData.subscribe((now, before) => {
      if (now.projects !== before.projects) look();
    }),
  ];
  look();
  return () => {
    isOver = true;
    stops.forEach((stop) => stop());
    waits.forEach((wait) => clearTimeout(wait));
  };
}

// ---- one of two plans -----------------------------------------------------------------------

export type Kept = "here" | "there";
interface Asked {
  /** The line the question stands in. Null while nothing is asked. */
  line: string | null;
  keep: Kept;
  isGoing: boolean;
  problem: Problem | null;
}
const NOTHING: Asked = { line: null, keep: "here", isGoing: false, problem: null };

/** One question at a time. What was begun goes on while another page of the settings is open. */
export const useAsked = create<Asked>(() => NOTHING);
export function askKeep(line: string, keep: Kept): void {
  if (!useAsked.getState().isGoing) useAsked.setState({ ...NOTHING, line, keep });
}
export const forget = () => useAsked.setState(NOTHING);

/**
 * Has the other plan give way: its own host is asked, with the computer whose plan stays
 * (docs/inside.md section 9.3). The question stays until the page sees that there is one plan.
 */
export async function keepPlan(project: string, { computer, theirs }: Line): Promise<void> {
  const { keep, isGoing } = useAsked.getState();
  const { self } = useShell.getState();
  if (isGoing || (keep === "here" && !self)) return;
  useAsked.setState({ isGoing: true, problem: null });
  const places = keep === "here" ? theirs.map(({ place }) => place) : [null];
  const to = keep === "here" && self ? self : computer;
  for (const place of places) {
    const reply = await askAt(place, "plan.yield", {
      project: place?.project ?? project,
      to,
      change: crypto.randomUUID(),
    });
    if (!reply.ok) return useAsked.setState({ isGoing: false, problem: reply.error });
    if (place) await readPlan(place);
    else open("plan.show", { workspace: project }).again();
  }
  announce(
    keep === "here"
      ? t("computers.project.kept.here")
      : t("computers.project.kept.there", { computer: computer.name }),
  );
}
