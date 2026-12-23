// The events of a Run that its tab has read (docs/extension.md section 15.5). A Run's events never
// change and are numbered without a gap, so each look asks only for those after the newest one.
import { GAPS_BEFORE_INCOMPLETE, applyRunEvents, type RunTrack } from "./remote/watch";
import type { CodeRunEvent } from "./shared/coderun";

/** One page of `coderun.events` after a number. */
export type EventPage = (after: number) => Promise<{ events: CodeRunEvent[]; more: boolean }>;

const MAX_PAGES = 100;

export class RunHistory {
  readonly events: CodeRunEvent[] = [];
  private track: RunTrack = { last: 0, gaps: 0, incomplete: false };

  /** An event is missing that three answers in a row did not have. */
  get incomplete(): boolean {
    return this.track.incomplete;
  }

  /**
   * Reads what came since the last look. Where an event is missing it asks again from there; when
   * the third answer does not have it either, the tab takes what there is.
   */
  async read(ask: EventPage): Promise<void> {
    for (let page = 0; page < MAX_PAGES; page++) {
      const { events, more } = await ask(this.track.last);
      const { track, applied, refetchFrom } = applyRunEvents(this.track, events);
      this.events.push(...applied);
      this.track = track;
      if (refetchFrom !== null) {
        if (track.gaps < GAPS_BEFORE_INCOMPLETE) continue;
        const rest = events.filter((event) => event.seq > refetchFrom);
        this.events.push(...rest);
        this.track = { ...track, last: Math.max(...rest.map((event) => event.seq)), gaps: 0 };
      }
      if (!more || events.length === 0) return;
    }
  }
}
