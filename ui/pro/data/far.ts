// What the paired computers recorded of the project on screen (docs/canvas-timeline.md section 15.2).
// Their events stand in the one model of recorded.ts, with keys for what they name, so two hosts that
// give the same ID stay two things and a request finds its computer (ui/state/route.ts).
//
// Each computer is asked by itself, one question at a time: when ui/state/far.ts has read its news, and
// when the person goes further back. What was read of it stays while it is away, and goes when it is
// paired no more. The events are kept here as well, so that the model can begin anew without a question.
import type { AppEvent } from "../../../shared/app.ts";
import type { Result } from "../../../shared/host.ts";
import { askHost } from "../../bridge.ts";
import { keyOf, useFar, type FarComputer, type FarState, type Place } from "../../state/far.ts";
import { share } from "../../state/share.ts";
import { FIRST, Loop, PAGE, type Here } from "./loop.ts";

/**
 * An event of a paired computer as the screens of this one hold it: with keys for its own ID, its
 * conversations and its instruction. The step keeps its ID, as it is one of the one plan.
 */
export const eventHere = (place: Place, event: AppEvent): AppEvent => ({
  ...event,
  id: keyOf(place, event.id),
  call: event.call === null ? null : keyOf(place, event.call),
  ...(event.calls && { calls: event.calls.map((call) => keyOf(place, call)) }),
  prompt: event.prompt === null ? null : keyOf(place, event.prompt),
});

type Kinds = AppEvent["kind"][];

interface Question {
  /** The key of an event. */
  before?: number;
  /** A number of the journal there. */
  after?: number;
  limit: number;
}

/** What an answer brings into the model, and the keys of what goes from it. */
interface Change {
  put: AppEvent[];
  gone: ReadonlySet<number>;
}
const NONE: ReadonlySet<number> = new Set();

/** What was read of one project of a paired computer. */
class Read {
  readonly key: string;
  place: Place;
  /** By their keys. */
  readonly events = new Map<number, AppEvent>();
  /** As `Recorded.from`; before the first answer everything is missing. */
  from: number | null = Infinity;
  /** Another one when it is read anew: an answer to a question from before that is not taken. */
  turn = 0;
  /** Up to which change of the journal there everything is here; null before the first answer. */
  #seq: number | null = null;
  /** The news that had come when the last answer was asked for: it has them for sure. */
  #heard = 0;
  /** One answer did not hold all that is new. */
  #more = false;
  /** The oldest event of the pages of this turn, which have no gap, and how far back they go. */
  #edge: number | null = null;
  #back: number | null = Infinity;
  /** While what is known is read again: what came of it. */
  #seen: Set<number> | null = null;

  constructor(key: string, place: Place) {
    this.key = key;
    this.place = place;
  }

  /** What to ask for now: the newest first, then what is new, then what is missing further back. */
  next(news: number, wanted: number): Question | null {
    if (this.#seq === null) return { limit: FIRST };
    if (this.#more || news > Math.max(this.#seq, this.#heard))
      return { after: this.#seq, limit: PAGE };
    return this.#edge !== null && this.#isMissing(wanted)
      ? { before: this.#edge, limit: PAGE }
      : null;
  }

  #isMissing(wanted: number): boolean {
    return this.#back !== null && this.#back > wanted;
  }

  take(asked: Question, reply: Result<"app.events">, news: number, wanted: number): Change {
    const { events, more, seq } = reply;
    const put: AppEvent[] = [];
    for (const event of events) {
      const id = keyOf(this.place, event.id);
      const before = this.events.get(id);
      const next = share(before, eventHere(this.place, event));
      this.#seen?.add(id);
      if (next === before) continue;
      this.events.set(id, next);
      put.push(next);
    }
    if (asked.after === undefined) {
      const [first] = events;
      if (first) this.#edge = keyOf(this.place, first.id);
      this.#back = more && first ? first.at : null;
    }
    // An older page says nothing of what came since the newest was read.
    if (asked.before === undefined) {
      this.#seq = seq;
      this.#heard = news;
      this.#more = asked.after !== undefined && more;
    }
    // What was read before stands until all of it was read again.
    if (this.#seen && this.#isMissing(wanted)) return { put, gone: NONE };
    const gone = this.#unseen();
    this.from = this.#back;
    return { put, gone };
  }

  /** What did not come again, as far back as it was read. */
  #unseen(): ReadonlySet<number> {
    const [seen, back] = [this.#seen, this.#back ?? -Infinity];
    this.#seen = null;
    if (!seen) return NONE;
    const gone = new Set<number>();
    for (const [id, { at }] of this.events) if (at >= back && !seen.has(id)) gone.add(id);
    for (const id of gone) this.events.delete(id);
    return gone;
  }

  /** Reads all of it once more. What is known stays meanwhile, and is not made anew when it is the same. */
  again(): void {
    this.turn += 1;
    this.#seq = null;
    this.#more = false;
    this.#edge = null;
    this.#back = Infinity;
    this.#seen = new Set();
  }

  /** The records there are other ones: nothing of what is known is in them. Tells what goes. */
  forget(): ReadonlySet<number> {
    const gone = new Set(this.events.keys());
    this.events.clear();
    this.from = Infinity;
    this.again();
    return gone;
  }
}

/** A paired computer that has the repository on screen. */
class Computer {
  readonly ref: string;
  readonly reads = new Map<string, Read>();
  readonly loop: Loop;
  /** Older events are on their way. */
  reading = false;
  #failed = false;
  #isAway = false;
  /** Only the waits are read: they are other ones when a request came or went, not at each report. */
  readonly #isOfWaits: boolean;
  /** The requests there and the conversations that ended, and the news that brought the last of them. */
  #asks = "";
  #news = 0;
  /** Its last answer to ui/state/far.ts, and the last one of the connection before this one. */
  #said: FarComputer | undefined;
  #old: FarComputer | undefined;
  /** The keys of its conversations. */
  #calls: ReadonlySet<string> = new Set();

  constructor(
    ref: string,
    step: (from: Computer, here: Here) => Promise<boolean>,
    isOn: () => boolean,
    isOfWaits: boolean,
  ) {
    this.ref = ref;
    this.#isOfWaits = isOfWaits;
    this.loop = new Loop(
      (here) => step(this, here),
      () => isOn() && this.#canAsk,
    );
  }

  /** As with ui/state/far.ts, a connection begins with what the computer says first. */
  get #canAsk(): boolean {
    return !this.#isAway && this.#said !== undefined && this.#said !== this.#old;
  }

  /** The number of its newest news that can have brought events. */
  get news(): number {
    return this.#news;
  }

  /** As `Recorded.from`. One that gives no answer now holds nobody up who goes further back. */
  get from(): number | null {
    if (!this.#canAsk || this.#failed) return null;
    return latest([...this.reads.values()].map(({ from }) => from));
  }

  failed(): void {
    this.#failed = true;
  }

  stop(): void {
    this.loop.stop();
    this.reading = false;
  }

  /** Follows what ui/state/far.ts knows of it now. Tells what goes from the model. */
  follow({ computers, calls }: FarState, project: string | null): number[] {
    const [said, before] = [computers[this.ref], this.#said];
    const reads = [...this.reads.values()];
    const isAway = reads.some(({ place }) => place.away !== null);
    if (isAway && !this.#isAway) {
      // Nobody can say what it did until it is back: all of it is read again then.
      this.stop();
      reads.forEach((read) => read.again());
      this.#old = said;
    }
    this.#isAway = isAway;
    if (said !== before) this.#failed = false;
    this.#said = said;
    if (said) {
      const asks = this.#isOfWaits ? asksIn(said) : "";
      // A journal that began anew has lower numbers: with the old one its next news would not count.
      if (!this.#isOfWaits || asks !== this.#asks || said.seq < this.#news) this.#news = said.seq;
      this.#asks = asks;
    }

    const there = new Set<string>();
    for (const call of calls)
      if (call.place.computer === this.ref && call.project === project) there.add(call.key);
    const isForgotten = [...this.#calls].some((key) => !there.has(key));
    this.#calls = there;
    // The number of a journal only rises.
    if (said && before && said.seq < before.seq) return reads.flatMap((read) => [...read.forget()]);
    // The events of a conversation went with it, or have the name that Codex gave it since.
    if (isForgotten) reads.forEach((read) => read.again());
    return [];
  }
}

/** What a wait begins and ends with. */
const asksIn = ({ requests, calls }: FarComputer): string =>
  JSON.stringify([
    requests.map(({ id, state }) => [id, state]),
    calls.flatMap(({ id, ended }) => (ended ? [id] : [])),
  ]);

/** The later of times before which something is missing; null when nothing is. */
export const latest = (times: readonly (number | null)[]): number | null =>
  times.reduce((last, at) => (at !== null && (last === null || at > last) ? at : last), null);

/** The events of the paired computers for the model of the project on screen. */
export class FarEvents {
  /** How far back the screen needs them. */
  readonly #wanted: () => number;
  /** Takes what came and what goes, and hears when `from` or `reading` can be other ones. */
  readonly #tell: (put: readonly AppEvent[], gone: ReadonlySet<number>) => void;
  readonly #only: { kinds?: Kinds };
  readonly #computers = new Map<string, Computer>();
  #project: string | null = null;
  #isOn = false;

  constructor(
    wanted: () => number,
    tell: (put: readonly AppEvent[], gone: ReadonlySet<number>) => void,
    /** The waits alone, as the canvas needs them. */
    only: "waits" | null = null,
  ) {
    this.#wanted = wanted;
    this.#tell = tell;
    this.#only = only ? { kinds: ["wait"] } : {};
    // Also while no screen asks: a computer that was away meanwhile is read whole again.
    useFar.subscribe((now, before) => {
      if (
        now.projects !== before.projects ||
        now.computers !== before.computers ||
        now.calls !== before.calls
      )
        this.#look();
    });
  }

  /** Every event that is known, of all computers. */
  get events(): AppEvent[] {
    return this.#all.flatMap(({ reads }) =>
      [...reads.values()].flatMap(({ events }) => [...events.values()]),
    );
  }

  /** As `Recorded.from`, over all computers that can be asked. */
  get from(): number | null {
    return latest(this.#all.map(({ from }) => from));
  }

  get reading(): boolean {
    return this.#all.some(({ reading }) => reading);
  }

  get #all(): Computer[] {
    return [...this.#computers.values()];
  }

  /** Another project is on screen. */
  show(project: string | null): void {
    if (project === this.#project) return;
    this.#project = project;
    for (const computer of this.#all) computer.stop();
    this.#computers.clear();
    this.#look();
  }

  readonly wake = (): void => {
    for (const { loop } of this.#all) loop.wake();
  };

  /** Asks while a screen shows the events. Returns how to stop. */
  start(): () => void {
    this.#isOn = true;
    this.wake();
    return () => {
      this.#isOn = false;
      for (const computer of this.#all) computer.stop();
    };
  }

  /** Follows the paired computers that have the repository on screen. */
  #look(): void {
    const far = useFar.getState();
    const mine =
      this.#project === null ? [] : far.projects.filter(({ here }) => here === this.#project);
    if (mine.length === 0 && this.#computers.size === 0) return;
    const gone: number[] = [];
    for (const [ref, computer] of this.#computers) {
      for (const [key, read] of computer.reads) {
        if (mine.some((one) => one.key === key)) continue;
        gone.push(...read.events.keys());
        computer.reads.delete(key);
      }
      if (computer.reads.size > 0) continue;
      computer.stop();
      this.#computers.delete(ref);
    }
    for (const { key, place } of mine) {
      let computer = this.#computers.get(place.computer);
      if (!computer) {
        computer = new Computer(
          place.computer,
          this.#ask,
          () => this.#isOn,
          this.#only.kinds !== undefined,
        );
        this.#computers.set(place.computer, computer);
      }
      const read = computer.reads.get(key);
      if (read) read.place = place;
      else computer.reads.set(key, new Read(key, place));
    }
    for (const computer of this.#all) gone.push(...computer.follow(far, this.#project));
    this.#tell([], new Set(gone));
    this.wake();
  }

  readonly #ask = async (computer: Computer, here: Here): Promise<boolean> => {
    const { news } = computer;
    const read = [...computer.reads.values()].find((one) => one.next(news, this.#wanted()));
    const asked = read?.next(news, this.#wanted());
    const reading = asked?.before !== undefined;
    if (computer.reading !== reading) {
      computer.reading = reading;
      this.#tell([], NONE);
    }
    if (!read || !asked) return false;
    const { turn } = read;
    const reply = await askHost("app.events", { project: read.key, ...this.#only, ...asked });
    if (!here()) return false;
    // It was let go or is read anew since: what is missing now is another question.
    if (computer.reads.get(read.key) !== read || read.turn !== turn) return true;
    if (!reply.ok) {
      computer.failed();
      computer.reading = false;
      this.#tell([], NONE);
      return false;
    }
    const { put, gone } = read.take(asked, reply.result, news, this.#wanted());
    this.#tell(put, gone);
    return true;
  };
}
