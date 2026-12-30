// The projects of one host and which of their plans count (docs/inside.md section 9.3, `The main
// process`), read again at each news of that host and never without one. And where the plan of a
// repository lives, by what every host says.
import type { Project } from "../../shared/app.ts";
import type { News } from "../host/link.ts";
import type { Ask } from "../host/work.ts";
import type { Clock } from "../update/updates.ts";
import { whyFailed } from "./rounds.ts";

/** When what could not be read is read again. */
export const AGAIN_MS = 5_000;

/** The plan of a project that is on more than one computer. */
export interface Held {
  /** The `ref` of a paired computer, null for this one. */
  computer: string | null;
  repo: string;
  /** Whether somebody reported a plan that is not replaced. Null while it is not read. */
  counts: boolean | null;
}

/**
 * On which computer the plan of each repository lives, null for this one: the one with the only plan
 * that counts. A repository with none or with several is not in it, and so is one of which something
 * is not read yet.
 */
export function homesOf(held: readonly Held[]): Map<string, string | null> {
  const homes = new Map<string, string | null>();
  for (const repo of new Set(held.map((one) => one.repo))) {
    const [one, ...more] = held.filter((some) => some.repo === repo && some.counts !== false);
    if (one?.counts && more.length === 0) homes.set(repo, one.computer);
  }
  return homes;
}

export interface ShelfOptions {
  ask: Ask;
  clock: Clock;
  /** Whether a plan is read: only of a repository that another computer has too. */
  isShared: (repo: string) => boolean;
  /** Something was read. */
  onRead: () => void;
  log: (line: string) => void;
}

export class Shelf {
  private readonly options: ShelfOptions;
  private known: readonly Project[] = [];
  /** Whether the plan of a project counts, by its ID. */
  private readonly plans = new Map<string, boolean>();
  private seq = 0;
  /** Nothing is read before the first news. */
  private isWhole = false;
  private isStale = false;
  private changed = new Set<string>();
  private isReading = false;
  /** Something could not be read, and it is read again after a while or at the next news. */
  private isPaused = false;
  private hasEnded = false;
  private callOff: () => void = () => undefined;

  constructor(options: ShelfOptions) {
    this.options = options;
  }

  /** In the order of the host: the one that was called last comes first. */
  get projects(): readonly Project[] {
    return this.known;
  }

  /** The plans of the repositories that another computer has too. */
  held(computer: string | null): Held[] {
    return this.known.flatMap(({ id, repo }) =>
      repo && this.options.isShared(repo)
        ? [{ computer, repo, counts: this.plans.get(id) ?? null }]
        : [],
    );
  }

  /** The host has news. News that come while it is read are read after it, together. */
  hear({ changed, first }: Omit<News, "seq">): void {
    this.isStale = true;
    this.isWhole ||= first;
    for (const project of changed) this.changed.add(project);
    this.goOn();
  }

  /** Reads what is not known, if there is something. Never rejects. */
  async read(): Promise<void> {
    if (this.isReading || this.isPaused || this.hasEnded || !this.isMissing()) return;
    this.isReading = true;
    try {
      while (!this.hasEnded && this.isMissing()) await this.readNext();
    } catch (error) {
      if (this.hasEnded) return;
      this.options.log(`The projects could not be read: ${whyFailed(error)}.`);
      this.isPaused = true;
      this.callOff = this.options.clock.later(AGAIN_MS, () => this.goOn());
    } finally {
      this.isReading = false;
    }
    if (!this.hasEnded) this.options.onRead();
  }

  end(): void {
    this.hasEnded = true;
    this.callOff();
  }

  private goOn(): void {
    this.callOff();
    this.isPaused = false;
    void this.read();
  }

  private unread(): Project | undefined {
    const { isShared } = this.options;
    return this.known.find(({ id, repo }) => repo && isShared(repo) && !this.plans.has(id));
  }

  private isMissing(): boolean {
    return this.isStale || this.unread() !== undefined;
  }

  private async readNext(): Promise<void> {
    if (this.isStale) return this.readProjects();
    const { id } = this.unread()!;
    this.plans.set(id, await this.countsIn(id));
  }

  private async readProjects(): Promise<void> {
    const { isWhole, changed, seq } = this;
    this.isStale = this.isWhole = false;
    this.changed = new Set();
    if (isWhole || changed.has("*")) this.plans.clear();
    else for (const id of changed) this.plans.delete(id);
    try {
      const state = await this.options.ask("app.state", isWhole ? {} : { after: seq });
      this.known = state.projects ?? this.known;
      this.seq = state.seq;
    } catch (error) {
      this.isStale = this.isWhole = true;
      throw error;
    }
  }

  private async countsIn(workspace: string): Promise<boolean> {
    try {
      const plan = await this.options.ask("plan.show", { workspace });
      // The to-do list of a conversation stands for a plan on the screen, and for none between hosts.
      return plan?.from === "reported" && plan.state !== "replaced";
    } catch (error) {
      // The project went since the list was read, and its plan with it.
      if ((error as { kind?: unknown }).kind === "not_found") return false;
      throw error;
    }
  }
}
