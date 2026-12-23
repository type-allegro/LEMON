// The events of the selected session that the window holds (docs/extension.md section 6.4): its
// newest page, and those the person asked for, as older ones or by a link to an event. What lies
// between two pages is a gap: the window names it, so that it never reads as time in which nothing
// happened. A link leads to an event, a request or an episode; the page that holds it is read when
// it is not here.
import type { JournalEvent } from "../shared/journal";
import type { EventGap, LinkTarget, TimelineTarget } from "../shared/messages";
import { EVENT_PAGE, joinEvents, type SessionDetails } from "./journal";

/** How many pages of what came while desktop was away are read without being asked for. */
const RETURN_PAGES = 10;

/** Every event of the session with an ID from `from` to `to` is here. */
interface Span {
  from: number;
  to: number;
}

/** What `EventPages` needs of the window: the selected session and its host. */
export interface PagesHost {
  /** The selected session as it was read; null until it is, and once another one is chosen. */
  detail(): SessionDetails | null;
  /** The newest `EVENT_PAGE` events of the selected session below `before`, from its host. */
  page(before: number): Promise<JournalEvent[]>;
  /** The first event of an episode of the selected session, from its host; null without one. */
  firstOf(episode: number): Promise<number | null>;
  /** Why a read failed, in the person's language. */
  reason(error: unknown): string;
  /** The state has something new to show. */
  changed(): void;
}

export class EventPages {
  /** What is here, oldest first; no two of them touch. */
  private spans: Span[] = [];
  /** More than the newest page was read: from then on no event that was read is dropped. */
  private more = false;
  private link: LinkTarget | null = null;
  /** The link that was looked for in the session. */
  private sought: LinkTarget | null = null;
  private links = 0;
  /** The link whose end a page was told. */
  private told = 0;
  /** Another one each time the session is read anew. */
  private visit = 0;
  /** What became of the gaps that were asked for, by the event each comes after. */
  private readonly asked = new Map<number, Pick<EventGap, "state" | "reason">>();
  /** The newest event that was here when desktop came back; null once what came since is read. */
  private until: number | null = null;
  /** The newest page was read since then. */
  private back = false;

  constructor(private readonly host: PagesHost) {}

  /** Another session: nothing of the last one stays. */
  reset(): void {
    this.again();
    this.link = null;
  }

  /**
   * The session is read anew from another connection to its host: nothing that was read stays, and
   * a link that still loads is looked for once more.
   */
  again(): void {
    this.visit += 1;
    this.spans = [];
    this.more = false;
    this.sought = null;
    this.asked.clear();
    this.until = null;
    this.back = false;
  }

  /**
   * Desktop is reached again. Its watch loop brings every event that changed meanwhile (`EventNews`),
   * so what was read of the session is still right and stays. What the lost link let down is tried
   * again, and what came meanwhile is read up to the newest page (`fill`).
   */
  returned(): void {
    this.visit += 1;
    this.sought = null;
    if (this.link?.state === "failed") Object.assign(this.link, { state: "loading", reason: null });
    this.asked.clear();
    this.until = this.spans.at(-1)?.to ?? null;
    this.back = false;
    this.more ||= this.until !== null;
  }

  /** Reads the events between those that were here and the newest page, once desktop is back. */
  async fill(): Promise<void> {
    const { until, visit } = this;
    if (until === null || !this.back) return;
    this.until = null;
    for (let read = 0; read < RETURN_PAGES && visit === this.visit; read++) {
      const before = this.spans.at(-2);
      const gap = this.gaps(this.host.detail()?.events ?? []).at(-1);
      // Only the gap that the time without desktop left: the person left the others.
      if (!before || before.to < until || !gap || gap.state) return;
      await this.loadGap(gap.after, gap.before);
    }
  }

  /** Whether every event of the session around `id` is here. */
  holds(id: number): boolean {
    return this.spans.some(({ from, to }) => id >= from && id <= to);
  }

  /** The events to hold once the newest page was read again, with those that were here (`held`). */
  newest(page: JournalEvent[], held: JournalEvent[]): JournalEvent[] {
    const span = { from: startOf(page), to: page.at(-1)?.id ?? 0 };
    this.back = true;
    if (!this.more) {
      this.spans = [span];
      return page;
    }
    this.add(span);
    return joinEvents(held, page);
  }

  /** Whether the session has events before the first one that is here. */
  earlier(events: readonly JournalEvent[]): boolean {
    const first = events[0];
    if (!first) return false;
    return (this.spans.find((span) => first.id <= span.to)?.from ?? 0) > 0;
  }

  /** Those of `events` after the last gap, and whether the session has events before them. */
  latest(events: readonly JournalEvent[]): { events: JournalEvent[]; earlier: boolean } {
    const from = this.spans.at(-1)?.from ?? 0;
    return { events: events.filter(({ id }) => id >= from), earlier: from > 0 };
  }

  /** What is not here between two events that are, oldest first. */
  gaps(events: readonly JournalEvent[]): EventGap[] {
    const gaps: EventGap[] = [];
    for (const [index, span] of this.spans.entries()) {
      const next = this.spans[index + 1];
      const after = events.filter(({ id }) => id <= span.to).at(-1)?.id;
      const before = next && events.find(({ id }) => id >= next.from)?.id;
      if (after !== undefined && before !== undefined)
        gaps.push({ after, before, ...this.asked.get(after) });
    }
    return gaps;
  }

  /** Reads the page before event `before`, the oldest one that is here (`Load earlier`). */
  async loadEarlier(before: number): Promise<void> {
    const detail = this.host.detail();
    if (!detail || !this.earlier(detail.events)) return;
    const { visit } = this;
    const page = await this.host.page(before);
    if (visit !== this.visit) return;
    this.take(page, before);
    this.host.changed();
  }

  /**
   * Reads what comes after event `after` of a gap, so that a person who reads on from there finds
   * the next events; where the session has none for long, those that end the gap.
   */
  async loadGap(after: number, before: number): Promise<void> {
    const detail = this.host.detail();
    const gap = detail && this.gaps(detail.events).find((item) => item.after === after);
    if (!detail || gap?.before !== before || gap.state === "loading") return;
    const { visit } = this;
    this.asked.set(after, { state: "loading" });
    this.host.changed();
    try {
      const last = await this.readFrom(detail.events, after + 1, before, 0.8);
      if (visit !== this.visit) return;
      if (last <= after) {
        const page = await this.host.page(before);
        if (visit !== this.visit) return;
        this.take(page, before);
      }
      this.asked.delete(after);
    } catch (error) {
      if (visit !== this.visit) return;
      this.asked.set(after, { state: "failed", reason: this.host.reason(error) });
    }
    this.host.changed();
  }

  /** A link was followed: the state says where it leads once the session is here (`seek`). */
  follow(want: TimelineTarget): void {
    this.link = { id: ++this.links, want, event: null, state: "loading", reason: null };
    this.host.changed();
  }

  /** What the page is told of the link that was followed last. */
  target(): LinkTarget | null {
    return this.link && { ...this.link };
  }

  /** A page was sent `target`. */
  sent(target: LinkTarget | null | undefined): void {
    if (target && target.state !== "loading") this.told = target.id;
  }

  /** A page that starts anew does not go once more to where the last one was led. */
  settle(): void {
    if (this.link?.id === this.told) this.link = null;
  }

  /**
   * Looks for what the link names in the session, now that it is read: what is here is found at
   * once, else the page that holds it is read, and the state says meanwhile that it is.
   */
  seek(): void {
    const { link } = this;
    const detail = this.host.detail();
    if (!link || link.state !== "loading" || this.sought === link || !detail) return;
    this.sought = link;
    const place = placeOf(link.want, detail);
    if (!place) link.state = "gone";
    else if (place.event !== null && has(detail, place.event))
      Object.assign(link, { event: place.event, state: "here" });
    else void this.find(link, place);
  }

  private async find(link: LinkTarget, place: Place): Promise<void> {
    const { visit } = this;
    const over = () => visit !== this.visit || this.link !== link;
    try {
      const near =
        place.near ?? (place.episode === null ? null : await this.host.firstOf(place.episode));
      if (over()) return;
      const { events } = this.host.detail()!;
      if (near !== null && !events.some(({ id }) => id === near))
        await this.readFrom(events, near, Infinity, 0.5);
      if (over()) return;
      const now = this.host.detail()!;
      const event =
        place.event ?? (place.episode === null ? placeOf(link.want, now)?.event : near) ?? null;
      // The heading of an episode is there without its events.
      const here = event === null ? place.episode !== null : has(now, event);
      Object.assign(link, { event, state: here ? "here" : "gone" });
    } catch (error) {
      if (over()) return;
      Object.assign(link, { state: "failed", reason: this.host.reason(error) });
    }
    this.host.changed();
  }

  /**
   * Reads a page that has every event from `from` on, and says which is its last. An ID is of the
   * whole host, so how many of the session's events lie in a stretch of them is not known: the page
   * goes on for as long as `share` of a page takes among the events that are here, and is asked for
   * again, shorter, when it begins after `from`. 500 IDs hold at most 500 events, so the shortest
   * one has them all.
   */
  private async readFrom(
    events: readonly JournalEvent[],
    from: number,
    end: number,
    share: number,
  ): Promise<number> {
    const { visit } = this;
    const until = Math.min(end, events.find(({ id }) => id > from)?.id ?? Infinity);
    const shortest = EVENT_PAGE * share;
    let reach = Math.min(until - from, Math.max(shortest, shortest * apart(events, from)));
    for (;;) {
      const before = from + Math.ceil(reach);
      const page = await this.host.page(before);
      if (visit !== this.visit) return 0;
      if (startOf(page) > from && reach > EVENT_PAGE) {
        reach = Math.max(shortest, reach / 4);
        continue;
      }
      this.take(page, before);
      return page.at(-1)?.id ?? 0;
    }
  }

  /** Adds a page of the events below `before` to those that are here. */
  private take(page: JournalEvent[], before: number): void {
    const detail = this.host.detail()!;
    // An ID below one that is here is given: what the page does not have there is not of the
    // session. Above the newest one another event can still come.
    const given = detail.events.some(({ id }) => id >= before);
    this.more = true;
    this.add({ from: startOf(page), to: given ? before - 1 : (page.at(-1)?.id ?? 0) });
    detail.events = joinEvents(page, detail.events);
  }

  private add(span: Span): void {
    const spans: Span[] = [];
    for (const next of [...this.spans, span].sort((a, b) => a.from - b.from)) {
      const last = spans.at(-1);
      if (last && next.from <= last.to + 1) last.to = Math.max(last.to, next.to);
      else spans.push({ ...next });
    }
    this.spans = spans;
  }
}

/** From which ID on a page has every event: from the first of all when it is not a full one. */
function startOf(page: readonly JournalEvent[]): number {
  return page.length < EVENT_PAGE ? 0 : page[0]!.id;
}

/** How far apart the IDs of the events next to `id` are. */
function apart(events: readonly JournalEvent[], id: number): number {
  const older = events.filter((event) => event.id < id).slice(-EVENT_PAGE);
  const newer = events.filter((event) => event.id >= id).slice(0, EVENT_PAGE);
  const near = older.length > 1 ? older : newer;
  return near.length > 1 ? (near.at(-1)!.id - near[0]!.id) / (near.length - 1) : 1;
}

const has = (detail: SessionDetails, event: number) => detail.events.some(({ id }) => id === event);

/** Where what a link names is, as far as the session tells without the events that are not here. */
interface Place {
  event: number | null;
  /** An ID the event is near, when it is not known itself. */
  near: number | null;
  /** The episode whose first event it is. */
  episode: number | null;
}

/** Null when the session has no such thing. */
function placeOf(want: TimelineTarget, detail: SessionDetails): Place | null {
  if ("event" in want) return { event: want.event, near: want.event, episode: null };
  if ("episode" in want) {
    const episode = detail.episodes.find(({ id }) => id === want.episode);
    if (!episode) return null;
    return { event: episode.instruction, near: episode.instruction, episode: episode.id };
  }
  const told = detail.events.filter(
    ({ detail: item }) => item.kind === "approval" && item.approval === want.request,
  );
  const last = told.at(-1)?.id ?? null;
  const approval = detail.approvals.find(({ id }) => id === want.request);
  // The host stores the event that tells of a request's last move right after the move.
  if (approval) return { event: last, near: approval.seq, episode: null };
  // The event of a question says how it ended. Where none is here (it waits, or an older host stored
  // none), the decision it became leads there, else its episode.
  const question = detail.questions.find(({ id }) => id === want.request);
  if (!question) return null;
  if (last !== null) return { event: last, near: last, episode: null };
  const { event } = detail.decisions.find(({ id }) => id === question.decision) ?? { event: null };
  if (event !== null) return { event, near: event, episode: null };
  return question.episode === null ? null : placeOf({ episode: question.episode }, detail);
}
