// Full detail of an episode (its session, events, decisions and steps), fetched with
// journal.episode (docs/extension.md section 22.1) and cached until the episode changes.
import { inWords } from "../refusal";
import type { LemonService } from "../service";
import type { JournalMethods } from "../shared/journal";
import type { Step } from "../shared/session";

/** What `journal.episode` returns. */
export type EpisodeDetail = JournalMethods["journal.episode"]["result"];

interface Cached {
  seq: number;
  at: number;
  detail: EpisodeDetail;
}

const TTL_MS = 60_000;

/**
 * The command behind an edit that the host found after a command (section 5.8): the edit event's
 * `detail.via` names the command event by `id`. `undefined` for any other edit.
 */
export function commandBehind(
  events: readonly EpisodeDetail["events"][number][],
  edit: number,
): string | undefined {
  const found = events.find((e) => e.id === edit);
  if (!found || found.detail.kind !== "edit" || found.detail.via === undefined) return undefined;
  const via = found.detail.via;
  const command = events.find((e) => e.id === via);
  return command && command.detail.kind === "command" ? command.detail.command : undefined;
}

export class EpisodeDetails {
  private readonly cache = new Map<number, Cached>();
  /** The steps of each session (`sessionSteps`), by workspace and session ID. */
  private readonly sessions = new Map<
    string,
    { seq: number; at: number; steps: Promise<Step[]> }
  >();

  constructor(
    private readonly service: LemonService,
    private readonly now: () => number = Date.now,
  ) {}

  /** Detail from the host. Cached while the episode keeps its `seq`. */
  async get(workspace: string, id: number, fresh = false): Promise<EpisodeDetail> {
    const state = this.service.stateByWorkspace(workspace);
    const known = state?.episodes.get(id);
    const have = this.cache.get(id);
    if (!fresh && have && known && have.seq === known.seq && this.now() - have.at < TTL_MS) {
      return have.detail;
    }
    const journal = this.service.journal;
    if (!journal)
      throw new Error(inWords("changes.error.noHost", "LEMON is not connected to its host yet."));
    const detail = await journal.call("journal.episode", { workspace, id }, 10_000);
    this.cache.set(id, { seq: detail.episode.seq, at: this.now(), detail });
    return detail;
  }

  /**
   * The detail of the episode that holds event `event`, asked again when a cached one does not
   * hold it yet, or what is in memory when the host cannot answer. None for an event before its
   * session's first instruction (`episode` null).
   */
  async ofEvent(
    workspace: string,
    episode: number | null,
    event: number,
  ): Promise<EpisodeDetail | undefined> {
    if (episode === null) return undefined;
    try {
      const detail = await this.get(workspace, episode);
      if (detail.events.some((e) => e.id === event)) return detail;
      return await this.get(workspace, episode, true);
    } catch {
      return this.local(workspace, episode);
    }
  }

  /**
   * The command behind edit event `edit` of an episode, if the host found it after a command. Looks
   * at the events in memory first and asks the host only when they do not settle it.
   */
  async via(workspace: string, episode: number, edit: number): Promise<string | undefined> {
    const local = this.local(workspace, episode)?.events ?? [];
    const known = commandBehind(local, edit);
    if (known) return known;
    const seen = local.find((e) => e.id === edit);
    if (seen && seen.detail.kind === "edit" && seen.detail.via === undefined) return undefined;
    try {
      let events = (await this.get(workspace, episode)).events;
      // A cached detail from before the edit was stored does not know it: ask again.
      if (!events.some((e) => e.id === edit)) {
        events = (await this.get(workspace, episode, true)).events;
      }
      return commandBehind(events, edit);
    } catch {
      return undefined;
    }
  }

  /**
   * The steps the step of an edit of `detail`'s episode is found among (shared/editStep.ts): the
   * steps of its session, since a plan stated in one episode stays the session's plan until a newer
   * one replaces it (section 9.1), with the episode's own steps as `detail` has them. The session's
   * steps come from `journal.session` (one event asked, every step returned) and are kept while the
   * session keeps its `seq`, at most a minute; one call serves every edit asked meanwhile. When the
   * host cannot answer, the episode's steps alone.
   */
  async sessionSteps(workspace: string, detail: EpisodeDetail): Promise<Step[]> {
    const id = detail.session.id;
    const key = `${workspace}\n${id}`;
    const seq =
      this.service.stateByWorkspace(workspace)?.sessions.get(id)?.seq ?? detail.session.seq;
    let have = this.sessions.get(key);
    if (!have || have.seq !== seq || this.now() - have.at >= TTL_MS) {
      const journal = this.service.journal;
      if (!journal) return detail.steps;
      const steps = journal
        .call("journal.session", { workspace, id, limit: 1 }, 10_000)
        .then((view) => view.steps);
      have = { seq, at: this.now(), steps };
      this.sessions.set(key, have);
      // A failed read is not kept: the next edit asks again.
      steps.catch(() => {
        if (this.sessions.get(key)?.steps === steps) this.sessions.delete(key);
      });
    }
    let theirs: Step[];
    try {
      theirs = await have.steps;
    } catch {
      return detail.steps;
    }
    const mine = new Set(detail.steps.map((s) => s.id));
    return [...theirs.filter((s) => !mine.has(s.id)), ...detail.steps];
  }

  /** What is in memory, without a host call: the episode's events in the recent window. */
  local(workspace: string, id: number): EpisodeDetail | undefined {
    const state = this.service.stateByWorkspace(workspace);
    const episode = state?.episodes.get(id);
    const session = episode ? state?.sessions.get(episode.session) : undefined;
    if (!state || !episode || !session) return undefined;
    return {
      episode,
      session,
      events: state.events.filter((e) => e.episode === id),
      decisions: state.decisionList().filter((d) => d.episode === id),
      steps: [],
    };
  }
}
