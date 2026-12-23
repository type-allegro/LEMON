import type { HostClient } from "../client";
import type { JournalEvent } from "../shared/journal";
import { joinEvents, optional, type Selection, type SessionDetails } from "./journal";
import type { EventNews } from "./news";

/** How many events one read asks the host for. */
export const TRAIL_PAGE = 1000;

/** What a map draws of a session (section 12.7): where it was, its prompts and its checks. */
const drawn = ({ detail }: JournalEvent): boolean =>
  detail.kind === "edit" ||
  detail.kind === "read" ||
  detail.kind === "prompt" ||
  (detail.kind === "command" && !!detail.check);

/**
 * The events the maps of the window draw of the selected session. A map shows a window of time (the
 * last hour, or the activity its page chose), the window loads the newest events alone
 * (`EVENT_PAGE`), and an agent's telemetry can fill those within minutes: what is older is read
 * here, page by page, until the time is covered. The timeline keeps the events it loaded.
 */
export class MapTrail {
  private selection: Selection | null = null;
  private events: JournalEvent[] = [];
  /** The oldest and the newest event known without a gap, by ID. */
  private from = 0;
  private to = 0;
  /** When the oldest one was stored; every event is known where the session has no older one. */
  private since = Infinity;
  private reading: Selection | null = null;
  /** The newest event known when the host gave no answer: a newer read of the session asks again. */
  private stopped: number | null = null;

  constructor(
    /** The maps have more to draw. */
    private readonly changed: () => void,
  ) {}

  /**
   * Takes in the newest events the window read of the selected session, without a gap between them;
   * `earlier` says that there is more.
   */
  take(selection: Selection, events: readonly JournalEvent[], earlier: boolean): void {
    if (this.selection !== selection) {
      this.selection = selection;
      this.events = [];
      this.to = 0;
      this.stopped = null;
    }
    const first = events[0];
    const start = first?.id ?? 0;
    // More came since the last read than one page holds: what lies between is read again.
    if (this.to === 0 || start > this.to || start <= this.from) {
      this.from = start;
      this.since = earlier && first ? first.at : -Infinity;
    }
    this.to = Math.max(this.to, events.at(-1)?.id ?? 0);
    this.events = joinEvents(this.events, events.filter(drawn));
  }

  /** Takes in the newer versions of the events it knows, and those that joined their time. */
  renew(selection: Selection, news: EventNews): void {
    if (this.selection !== selection) return;
    const known = (id: number) => id >= this.from && id <= this.to;
    this.events = news.into(this.events, selection.session, known, drawn);
  }

  /** The session with every event its maps draw, for the maps alone. */
  whole(detail: SessionDetails): SessionDetails {
    if (this.selection?.session !== detail.session.id) return detail;
    const here = new Set(detail.events.map(({ id }) => id));
    return this.events.every(({ id }) => here.has(id))
      ? detail
      : { ...detail, events: joinEvents(this.events, detail.events) };
  }

  /** Reads the events of the session back to the time `since`, once and beside everything else. */
  async read(client: Pick<HostClient, "call">, workspace: string, since: number): Promise<void> {
    const selection = this.selection;
    const covered = () => this.since < since || this.stopped === this.to;
    if (!selection || this.reading === selection || covered()) return;
    this.reading = selection;
    let found = false;
    while (this.selection === selection && !covered()) {
      const before = this.from;
      const page = await optional(client, "journal.session", {
        workspace,
        id: selection.session,
        before,
        limit: TRAIL_PAGE,
      });
      if (this.selection !== selection) break;
      if (!page) {
        this.stopped = this.to;
        break;
      }
      const older = page.events.filter(drawn);
      this.events = joinEvents(older, this.events);
      found ||= older.length > 0;
      // The window may have loaded more meanwhile, or lost its place: the next page follows that.
      if (this.from !== before) continue;
      const first = page.events[0];
      const more = first && first.id < before && page.events.length === TRAIL_PAGE;
      if (first) this.from = first.id;
      this.since = more ? first.at : -Infinity;
    }
    if (this.reading === selection) this.reading = null;
    if (found && this.selection === selection) this.changed();
  }
}
