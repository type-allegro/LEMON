// One project over two computers (docs/inside.md section 9.3, `The main process`): for each paired
// computer that is connected the place of this window there, its news, and the calls of plan tools that
// are carried between its host and the one of this computer. computers.ts says who is connected and
// asks them. Everything here ends with the connection it is for.
import type { Far, PlanCarry, Project } from "../../shared/app.ts";
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import { HostError, NobodyError } from "../host/client.ts";
import type { Presence } from "../host/lease.ts";
import type { News } from "../host/link.ts";
import type { Ask } from "../host/work.ts";
import type { Clock } from "../update/updates.ts";
import { refusal } from "../update/words.ts";
import { CARRY_MS, Carrier } from "./carrier.ts";
import type { Whose } from "./connection.ts";
import { FarNews } from "./news.ts";
import { OwnHost, type OwnConnection } from "./own.ts";
import { Place } from "./place.ts";
import { Shelf, homesOf } from "./shelf.ts";
import { AwayError, PLAN_NOWHERE, planAway, planUnsure } from "./words.ts";

/** All of it is new. */
const START: Omit<News, "seq"> = { changed: [], first: true };

/**
 * For how long the own host keeps a question for calls when none waits. It hears where the plans live
 * with each question, so it is not the 5 s it could be.
 */
export const OWN_WAIT_MS = 1_000;
/** The pause between two such questions, and after one that the own host did not answer. */
const OWN_MS = 50;
const OWN_FAILED_MS = 1_000;
/** The pause between two questions to a paired computer, which never waits. */
export const FAR_MS = 500;
/** For how long the own host may take to answer what is not carried. */
const ANSWER_MS = 5_000;
/** For how long the answers are waited for that go to the own host when the window closes. */
const LAST_MS = 1_000;

const PLACE: readonly LemonMethod[] = ["app.attach", "app.beat"];
const NEWS: readonly LemonMethod[] = ["journal.wait"];
const PROJECTS: readonly LemonMethod[] = ["app.state"];
/** What a host serves that a plan can live at, or that sends calls to another one. */
const PLANS: readonly LemonMethod[] = [
  "app.state",
  "plan.show",
  "plan.carry",
  "plan.carried",
  "plan.far",
];

/** The host of this computer, as its `hello` said it. */
export interface Own {
  self: Far;
  methods: ReadonlySet<string>;
}

export interface TogetherOptions {
  clock: Clock;
  pid: number;
  version: string;
  /** Opens a connection to the host of this computer. */
  connect: () => OwnConnection;
  /** Asks the host of a paired computer. */
  ask: (
    ref: string,
    method: LemonMethod,
    params: Record<string, unknown>,
    whose: Whose,
  ) => Promise<unknown>;
  /** The names of the paired computers by their `ref`, also of those that are away. */
  paired: () => ReadonlyMap<string, string>;
  /** Something changed at this computer. */
  onNews: (ref: string, seq: number) => void;
  log: (line: string) => void;
}

/** What runs for one paired computer. Null is what its host does not serve. */
interface Joined {
  methods: ReadonlySet<string>;
  ask: (whose: Whose) => Ask;
  place: Place | null;
  news: FarNews | null;
  shelf: Shelf | null;
  carrier: Carrier | null;
}

const serves = ({ methods }: Pick<Joined, "methods">, those: readonly LemonMethod[]) =>
  those.every((method) => methods.has(method));

/** Why a call that was given to the computer `name` has no answer. */
const unsure = (name: string) => new AwayError(planUnsure(name));

const hasRepo = (projects: readonly Project[], repo: string) =>
  projects.some((project) => project.repo === repo);

export class Together {
  private readonly options: TogetherOptions;
  private readonly host: OwnHost;
  private readonly joined = new Map<string, Joined>();
  private own: Own | null = null;
  private shelf: Shelf | null = null;
  private carrier: Carrier | null = null;
  private presence: Presence = { visible: true, focused: false, project: null };
  /** Where the plan of each repository lives now, null for this computer. */
  private homes = new Map<string, string | null>();
  /** The paired computer where it lived last: a host keeps that too when no list names it. */
  private readonly last = new Map<string, string>();
  private hasEnded = false;

  constructor(options: TogetherOptions) {
    this.options = options;
    this.host = new OwnHost(options.connect);
  }

  /** The host of this computer is there, or it is gone. */
  ownIs(own: Own | null): void {
    this.own = own;
    this.arrange();
  }

  /** The host of this computer has news. */
  hear(news: Omit<News, "seq">): void {
    this.shelf?.hear(news);
  }

  /** What the window is now, with the project of this computer that is on screen. */
  present(presence: Presence): void {
    this.presence = { ...presence };
    this.place();
  }

  /** A paired computer is connected, and its host serves these. */
  join(ref: string, methods: ReadonlySet<string>): void {
    this.leave(ref);
    const { clock, pid, version, onNews } = this.options;
    const ask =
      (whose: Whose): Ask =>
      <M extends LemonMethod>(method: M, params: Params<M>) =>
        this.options.ask(ref, method, params as Record<string, unknown>, whose) as Promise<
          Result<M>
        >;
    const joined: Joined = { methods, ask, place: null, news: null, shelf: null, carrier: null };
    const log = (line: string) => this.options.log(`${ref}: ${line}`);
    const round = { ask: ask("round"), clock, log };
    this.joined.set(ref, joined);
    if (serves(joined, PLACE)) {
      const presence = { ...this.presence, project: null };
      joined.place = new Place({ ...round, pid, version, presence });
    }
    if (serves(joined, PROJECTS) && (joined.place || serves(joined, PLANS)))
      joined.shelf = this.shelfOf(round, (repo) => this.isAt(null, repo) && this.carries(ref));
    if (serves(joined, NEWS))
      joined.news = new FarNews({
        ...round,
        onNews: (news) => {
          onNews(ref, news.seq);
          joined.shelf?.hear(news);
        },
      });
    this.arrange();
    joined.place?.begin();
    // The first news come at once.
    if (joined.news) joined.news.begin();
    else joined.shelf?.hear(START);
  }

  /** It is not connected any more: nothing that is for it goes on. */
  leave(ref: string): void {
    const joined = this.joined.get(ref);
    if (!joined) return;
    this.joined.delete(ref);
    const { place, news, shelf, carrier } = joined;
    for (const part of [place, news, shelf]) part?.end();
    void carrier?.end();
    this.arrange();
  }

  /** The list of the paired computers is another one. */
  arrange(): void {
    if (this.hasEnded) return;
    const { own, joined, options } = this;
    const canCarry = own !== null && serves(own, PLANS);
    const isPaired = options.paired().size > 0;
    const hasShelves = [...joined.values()].some(({ shelf }) => shelf !== null);

    if (!own || !hasShelves || !serves(own, PROJECTS)) {
      this.shelf?.end();
      this.shelf = null;
    } else if (!this.shelf) {
      const ask: Ask = (method, params) => this.host.ask(method, params, ANSWER_MS);
      this.shelf = this.shelfOf({ ask, clock: options.clock, log: options.log }, (repo) =>
        [...joined.keys()].some((ref) => this.carries(ref) && this.isAt(ref, repo)),
      );
      this.shelf.hear(START);
    }

    if (canCarry && isPaired) this.beginOwn();
    else if (this.carrier) void this.endOwn(this.carrier);
    for (const [ref, one] of joined)
      if (this.carries(ref)) this.beginFar(ref, one);
      else {
        void one.carrier?.end();
        one.carrier = null;
      }
    this.settle();
  }

  /** The window closes. Resolves when nothing of it is left. */
  async end(): Promise<void> {
    for (const ref of [...this.joined.keys()]) this.leave(ref);
    this.hasEnded = true;
    this.shelf?.end();
    // The agents that wait here hear that their calls do not arrive any more.
    const answered = this.carrier?.end();
    if (answered) {
      let callOff = () => undefined as void;
      const late = new Promise<void>((done) => (callOff = this.options.clock.later(LAST_MS, done)));
      await Promise.race([answered, late]);
      callOff();
    }
    await this.host.close();
  }

  // ---- the projects and their plans -----------------------------------------------------------

  private shelfOf(
    round: { ask: Ask; clock: Clock; log: (line: string) => void },
    isShared: (repo: string) => boolean,
  ): Shelf {
    return new Shelf({ ...round, isShared, onRead: () => this.settle() });
  }

  /** The projects of a paired computer, or with null those of this one. */
  private projectsOf(ref: string | null): readonly Project[] {
    const shelf = ref === null ? this.shelf : this.joined.get(ref)?.shelf;
    return shelf?.projects ?? [];
  }

  private isAt(ref: string | null, repo: string): boolean {
    return hasRepo(this.projectsOf(ref), repo);
  }

  /** Whether calls are carried between this computer and that one: both hosts have to know how. */
  private carries(ref: string): boolean {
    const joined = this.joined.get(ref);
    return Boolean(this.own && joined && serves(this.own, PLANS) && serves(joined, PLANS));
  }

  /** Something is known that was not known before, or not any more. */
  private settle(): void {
    if (this.hasEnded) return;
    this.homes = homesOf([
      ...(this.shelf?.held(null) ?? []),
      ...[...this.joined].flatMap(([ref, { shelf }]) => shelf?.held(ref) ?? []),
    ]);
    for (const [repo, ref] of this.homes)
      if (ref === null) this.last.delete(repo);
      else this.last.set(repo, ref);
    this.place();
    // A repository can be on two computers since now.
    void this.shelf?.read();
    for (const { shelf } of this.joined.values()) void shelf?.read();
  }

  /** The project on screen has another ID on each computer, and none where it is not known. */
  private place(): void {
    const { project } = this.presence;
    const repo = this.projectsOf(null).find(({ id }) => id === project)?.repo;
    for (const [ref, { place }] of this.joined) {
      const there = repo ? this.projectsOf(ref).find((one) => one.repo === repo) : undefined;
      place?.set({ ...this.presence, project: there?.id ?? null });
    }
  }

  /** What the host here hears: the repositories whose plan is on a paired computer. */
  private plansAway(): ({ repo: string } & Far)[] {
    const names = this.options.paired();
    return [...this.homes].flatMap(([repo, computer]) => {
      const name = computer === null ? undefined : names.get(computer);
      return computer !== null && name !== undefined ? [{ repo, computer, name }] : [];
    });
  }

  /** What the host of a paired computer hears: its repositories whose plan is on this one. */
  private plansHere(ref: string): ({ repo: string } & Far)[] {
    const self = this.own?.self;
    if (!self) return [];
    return [...this.homes].flatMap(([repo, computer]) =>
      computer === null && this.isAt(ref, repo) ? [{ repo, ...self }] : [],
    );
  }

  // ---- the calls of plan tools ----------------------------------------------------------------

  /** From the conversations here to the computer of their plan. */
  private beginOwn(): void {
    if (this.carrier) return;
    const { clock, log } = this.options;
    this.carrier = new Carrier({
      clock,
      log,
      ms: OWN_MS,
      failedMs: OWN_FAILED_MS,
      carry: () =>
        this.host.ask(
          "plan.carry",
          { plans: this.plansAway(), wait: OWN_WAIT_MS },
          OWN_WAIT_MS + ANSWER_MS,
        ),
      far: (call) => this.giveFar(call),
      unsure: ({ repo }) => unsure(this.nameOf(this.homeOf(repo))),
      carried: (id, answer) => this.host.ask("plan.carried", { id, answer }, ANSWER_MS),
    });
    this.carrier.begin();
  }

  /** No computer is paired any more, or the host of this one is gone. */
  private async endOwn(carrier: Carrier): Promise<void> {
    this.carrier = null;
    await carrier.end();
    if (this.carrier === null) await this.host.close();
  }

  /** From the conversations of a paired computer to this one. */
  private beginFar(ref: string, joined: Joined): void {
    if (joined.carrier) return;
    const { clock, log } = this.options;
    const [round, now] = [joined.ask("round"), joined.ask("carrier")];
    joined.carrier = new Carrier({
      clock,
      log: (line) => log(`${ref}: ${line}`),
      ms: FAR_MS,
      carry: () => round("plan.carry", { plans: this.plansHere(ref), wait: 0 }),
      far: (call) => this.giveOwn(ref, call),
      unsure: () => unsure(this.own?.self.name ?? ""),
      carried: (id, answer) => now("plan.carried", { id, answer }),
    });
    joined.carrier.begin();
  }

  /** The paired computer that has the plan, or had it last. */
  private homeOf(repo: string): string | null {
    const names = this.options.paired();
    const ref = this.homes.get(repo) ?? this.last.get(repo);
    if (ref !== undefined && names.has(ref)) return ref;
    // The host here knows it from an earlier window, and it can be no other one.
    const [only, ...more] = names.keys();
    return only !== undefined && more.length === 0 ? only : null;
  }

  private nameOf(ref: string | null): string {
    return (ref !== null && this.options.paired().get(ref)) || "";
  }

  private async giveFar({ id, repo, tool, args, from }: PlanCarry): Promise<unknown> {
    const ref = this.homeOf(repo);
    if (ref === null || !this.own) throw refusal("conflict", PLAN_NOWHERE);
    const joined = this.joined.get(ref);
    const name = this.nameOf(ref);
    if (!joined) throw new AwayError(planAway(name));
    const params = { repo, tool, args, from: { ...from, ...this.own.self }, change: id };
    try {
      return await joined.ask("carrier")("plan.far", params);
    } catch (error) {
      // It was on its way when the connection ended.
      throw error instanceof AwayError ? unsure(name) : error;
    }
  }

  private async giveOwn(ref: string, call: PlanCarry): Promise<unknown> {
    const { id, repo, tool, args, from } = call;
    const name = this.own?.self.name ?? "";
    const there: Far = { computer: ref, name: this.nameOf(ref) };
    const params = { repo, tool, args, from: { ...from, ...there }, change: id };
    try {
      return await this.host.ask("plan.far", params, CARRY_MS);
    } catch (error) {
      if (error instanceof NobodyError) throw new AwayError(planAway(name));
      // Its host refused it, or it did not answer.
      throw error instanceof HostError && !error.answered ? unsure(name) : error;
    }
  }
}
