// What the person sent from the composer and its host has not taken (docs/extension.md section
// 6.5). A text is held here from Start or Send until the host accepted it: a refused one goes back
// into the composer with the reason, and a message for a session whose turn runs in the agent's own
// window waits for the turn's end. It is kept in the workspace state, so a reload loses none.
import type { FromWebview, OutboxItem, SessionWindowState } from "../shared/messages";

/** The key of the workspace state. */
export const OUTBOX_KEY = "lemon.window.outbox";
/** How many accepted requests, and sessions of accepted Starts, the page can still look up. */
const ACCEPTED = 50;

/** The session a Start began, by the `request` of the Start. */
export type Started = NonNullable<SessionWindowState["composer"]["started"]>[number];

/** A held text with what only the extension needs. */
export interface Held extends OutboxItem {
  workspace: string;
  /**
   * The change ID of a try that got no answer. The same ID goes with the next try, so a host that
   * did take the first one does not take it twice.
   */
  change: string | null;
  /** The write the link to desktop sends again once it is back (section 15.2), by its key. */
  replay?: string;
  /** A Start of the composer: it begins a session, which the window then shows. */
  start?: true;
  /** The person chose a session, or started another task, after this Start: that choice stays. */
  left?: true;
}

/** The messages that carry a text of the person which must not be lost. */
export type Carrier = Extract<FromWebview, { type: "start" | "send" | "newRun" }>;

/** A text that did not reach its host, and why; null when the person changed their mind. */
export class NotTaken extends Error {
  constructor(
    readonly reason: string | null,
    readonly code: string | null = null,
  ) {
    super(reason ?? "");
    this.name = "NotTaken";
  }
}

/** The key of a write that left as the link to desktop dropped: the link sends it once more. */
export function droppedKey(error: unknown): string | null {
  const data = (error as { data?: { uncertain?: { key?: unknown } } } | null)?.data;
  return typeof data?.uncertain?.key === "string" ? data.uncertain.key : null;
}

/** Whether a call failed without an answer of its host (`HostError`, `RemoteError`). */
export function unanswered(error: unknown): boolean {
  return (error as { answered?: unknown } | null)?.answered === false;
}

interface Store {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export function carries(message: FromWebview): message is Carrier {
  return message.type === "start" || message.type === "send" || message.type === "newRun";
}

function textOf(message: Carrier): string {
  if (message.type === "send") return message.text;
  return message.type === "start" ? message.prompt : message.task;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function isStarted(value: unknown): value is Started {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.host === "string" &&
    typeof value.session === "number"
  );
}

function isHeld(value: unknown): value is Held {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.host === "string" &&
    typeof item.workspace === "string" &&
    typeof item.text === "string" &&
    (item.session === null || typeof item.session === "number")
  );
}

/** One session of one computer. */
export const targetOf = (item: { host: string; session: number | null }) =>
  `${item.host}:${item.session}`;

export class Outbox {
  private items: Held[];
  private accepted: string[];
  private started: Started[];

  /**
   * `reloaded` is the reason of a text whose answer a reload of the window cut off. A message the
   * queue was sending waits again and keeps its change ID; a write the link to desktop sends again
   * keeps waiting for that answer.
   */
  constructor(
    private readonly store: Store,
    reloaded: string,
  ) {
    const stored = store.get<{ items?: unknown; accepted?: unknown; started?: unknown }>(
      OUTBOX_KEY,
    );
    this.accepted = (Array.isArray(stored?.accepted) ? stored.accepted : []).filter(
      (id): id is string => typeof id === "string",
    );
    this.started = (Array.isArray(stored?.started) ? stored.started : []).filter(isStarted);
    this.items = (Array.isArray(stored?.items) ? stored.items : []).filter(isHeld).map((item) => {
      if (item.state !== "sending" || item.replay !== undefined) return item;
      return item.change === null
        ? { ...item, state: "returned", reason: reloaded }
        : { ...item, state: "waiting" };
    });
  }

  /** The texts, the accepted requests and the sessions of the Starts, as the page gets them. */
  view(): Pick<SessionWindowState["composer"], "outbox" | "accepted" | "started"> {
    if (this.items.length === 0 && this.accepted.length === 0) return {};
    return {
      outbox: this.items.map(({ id, host, session, text, at, state, reason }) => ({
        id,
        host,
        session,
        text,
        at,
        state,
        reason,
      })),
      accepted: [...this.accepted],
      ...(this.started.length > 0 ? { started: [...this.started] } : {}),
    };
  }

  /** The waiting messages of each session, oldest first. */
  waiting(): Held[][] {
    const queues = new Map<string, Held[]>();
    for (const item of this.items) {
      if (item.session === null || item.state !== "waiting") continue;
      const key = targetOf(item);
      queues.set(key, [...(queues.get(key) ?? []), item]);
    }
    return [...queues.values()];
  }

  /** The texts whose write the link to desktop sends again. */
  replayed(): Held[] {
    return this.items.filter((item) => item.replay !== undefined);
  }

  get(id: string): Held | undefined {
    return this.items.find((item) => item.id === id);
  }

  /** Holds the text of a message until `accept`, `giveBack` or `wait`. */
  hold(message: Carrier, id: string, workspace: string, at: number): void {
    if (this.get(id)) return;
    this.items.push({
      id,
      host: message.host,
      workspace,
      session: message.type === "send" ? message.session : null,
      text: textOf(message),
      at,
      state: "sending",
      reason: null,
      change: null,
      ...(message.type === "start" ? { start: true } : {}),
    });
    this.save();
  }

  /** Its host took the text: it is used up. `session`: the one a Start began. */
  accept(id: string, session?: Omit<Started, "id">): void {
    if (!this.get(id)) return;
    this.items = this.items.filter((item) => item.id !== id);
    this.accepted = [...this.accepted, id].slice(-ACCEPTED);
    if (session) this.started = [...this.started, { id, ...session }].slice(-ACCEPTED);
    this.save();
  }

  /**
   * Whether a Start is on its way whose session the window shows next. One the dropped link sends
   * again later is not: that can take until desktop is back.
   */
  starting(): boolean {
    return this.items.some(
      (item) => item.start && !item.left && item.state === "sending" && item.replay === undefined,
    );
  }

  /** The person chose what the window shows: the session of an earlier Start does not take its place. */
  leaveStarts(): void {
    if (!this.items.some((item) => item.start && !item.left)) return;
    this.items = this.items.map((item) => (item.start ? { ...item, left: true } : item));
    this.save();
  }

  /** The text goes back into the composer; `reason` null when the person asked for it. */
  giveBack(id: string, reason: string | null): void {
    this.change(id, { state: "returned", reason, change: null, replay: undefined });
  }

  /** The message waits for the turn's end; with a `reason`, until the person tries again. */
  wait(id: string, reason: string | null = null, change: string | null = null): void {
    this.change(id, { state: "waiting", reason, change });
  }

  /** The queue sends the message with this change ID. */
  sending(id: string, change: string): void {
    this.change(id, { state: "sending", reason: null, change });
  }

  /** The link dropped after the write left: desktop answers it once the link is back. */
  replay(id: string, key: string, reason: string): void {
    this.change(id, { state: "sending", reason, replay: key });
  }

  /** The page has the text again. */
  forget(id: string): void {
    if (this.get(id)?.state !== "returned") return;
    this.items = this.items.filter((item) => item.id !== id);
    this.save();
  }

  private change(id: string, next: Partial<Held>): void {
    if (!this.get(id)) return;
    this.items = this.items.map((item) => (item.id === id ? { ...item, ...next } : item));
    this.save();
  }

  private save(): void {
    void this.store.update(OUTBOX_KEY, {
      items: this.items,
      accepted: this.accepted,
      started: this.started,
    });
  }
}
