// The newest versions of events, as the watch loops bring them (docs/extension.md sections 5.3 and
// 6.4): a commit that moves into a session, the end of a command, an answer that comes late. An event
// keeps its ID and takes the next `seq`, so what the window read of a session is stale until the new
// version is in it.
import type { JournalEvent } from "../shared/journal";

/** How many are kept for a page that is still on its way: two pages of a watch loop. */
const KEPT = 2000;

export class EventNews {
  private readonly events = new Map<number, JournalEvent>();

  clear(): void {
    this.events.clear();
  }

  add(events: readonly JournalEvent[]): void {
    for (const event of events) {
      if ((this.events.get(event.id)?.seq ?? 0) >= event.seq) continue;
      this.events.delete(event.id);
      this.events.set(event.id, event);
    }
    for (const id of this.events.keys()) {
      if (this.events.size <= KEPT) break;
      this.events.delete(id);
    }
  }

  /**
   * `held`, events of `session` by ID, with the newer versions: one that is here is replaced, or goes
   * once it is another session's; one that is not comes in where `covered` says that every event of
   * the session is here. `wanted` leaves out what the holder has no use for.
   */
  into(
    held: JournalEvent[],
    session: number,
    covered: (id: number) => boolean,
    wanted: (event: JournalEvent) => boolean = () => true,
  ): JournalEvent[] {
    if (this.events.size === 0) return held;
    const events = new Map(held.map((event) => [event.id, event]));
    let changed = false;
    for (const event of this.events.values()) {
      const known = events.get(event.id);
      if (known ? known.seq >= event.seq : !covered(event.id)) continue;
      if (event.session === session && wanted(event)) events.set(event.id, event);
      else if (!events.delete(event.id)) continue;
      changed = true;
    }
    return changed ? [...events.values()].sort((a, b) => a.id - b.id) : held;
  }
}
