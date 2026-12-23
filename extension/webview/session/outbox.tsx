// What the composer sent and its host has not taken (docs/extension.md section 6.5). The page keeps
// each text until the extension holds it (`composer.outbox`) or its host accepted it
// (`composer.accepted`); a text that comes back goes into the draft it left, before what the person
// typed since, with the reason beside it. What the person types while a Start is on its way is the
// draft of the session it begins. Messages that wait for a turn's end stand above the composer, each
// with a way to take it back.
import type { Tool } from "../../src/shared/journal";
import type { OutboxItem, SessionWindowState } from "../../src/shared/messages";
import { messageEffect } from "../../src/window/send";
import { t } from "../l10n";
import { Control, Icon } from "./Parts";
import type { Selected, Send } from "./presentation";

/** A text that left the composer and the extension has not named yet. */
export interface Sent {
  id: string;
  /** The draft it left: `newTask` or `host:session`. */
  key: string;
  text: string;
}

/** Why the text of a draft was not taken, shown beside it. */
export interface Note {
  kind: "start" | "send";
  reason: string;
}

/** A Start its host has not answered: the composer holds a draft of its own for its session. */
export interface Starting {
  /** The `request` of the Start. */
  id: string;
  tool: Tool;
  host: string;
  /** The session the page showed at Start, null for the start page. */
  from: string | null;
  /** The page went to another session since, whose own composer shows. */
  left: boolean;
}

/** The part of the page's kept presentation state this file changes. */
export interface Drafts {
  drafts: Record<string, string>;
  notes: Record<string, Note>;
  sent: Sent[];
  /** The returned texts already put back, so a state that still names one does not repeat it. */
  taken: string[];
  /** The Starts on their way, oldest first. */
  starting: Starting[];
}

export const NO_DRAFTS: Drafts = { drafts: {}, notes: {}, sent: [], taken: [], starting: [] };
export const NEW_TASK = "newTask";
const TAKEN = 50;
/** A text whose host has not answered for this long is shown as being sent. */
const SLOW_MS = 2000;

let requests = 0;
/** Names one text for `composer.outbox` and `composer.accepted`. */
export function newRequest(): string {
  requests += 1;
  return `${Date.now().toString(36)}-${requests}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The draft of the message to the session a Start begins, until its host names that session. */
export const startingKey = (id: string) => `starting:${id}`;

/** The session the Start `id` began, once its host answered. */
export function startedKey(composer: SessionWindowState["composer"], id: string): string | null {
  const made = composer.started?.find((item) => item.id === id);
  return made ? `${made.host}:${made.session}` : null;
}

export const draftKeyOf = (item: Pick<OutboxItem, "host" | "session">) =>
  item.session === null ? NEW_TASK : `${item.host}:${item.session}`;

const kindOf = (key: string): Note["kind"] => (key === NEW_TASK ? "start" : "send");

/**
 * What was typed into `text` where the cursor stood (`from` to `to`) until it became `now`; "" where
 * something else changed, so that the whole text goes.
 */
export function typedSince(
  { text, from, to }: { text: string; from: number; to: number },
  now: string,
): string {
  const [before, after] = [text.slice(0, from), text.slice(to)];
  const typed = now.length - before.length - after.length;
  if (now === text || typed <= 0 || !now.startsWith(before) || !now.endsWith(after)) return "";
  return now.slice(from, from + typed);
}

/** The returned text first, then what was typed since. */
export function joinDrafts(returned: string, typed: string | undefined): string {
  return typed?.trim() ? `${returned}\n\n${typed}` : returned;
}

function putBack(
  before: Drafts,
  id: string,
  key: string,
  text: string,
  reason: string | null,
): Drafts {
  // What was typed since a Start stands behind its task.
  const kept = endStart(before, id, key);
  const notes = { ...kept.notes };
  if (reason) notes[key] = { kind: kindOf(key), reason };
  return {
    ...kept,
    drafts: { ...kept.drafts, [key]: joinDrafts(text, kept.drafts[key]) },
    notes,
    taken: [...kept.taken, id].slice(-TAKEN),
    sent: kept.sent.filter((item) => item.id !== id),
  };
}

/** The Start `id` is answered: what was typed since goes into the draft `key`, before its text. */
function endStart<T extends Drafts>(kept: T, id: string, key: string): T {
  if (!kept.starting.some((item) => item.id === id)) return kept;
  const { [startingKey(id)]: typed, ...drafts } = kept.drafts;
  if (typed && (typed.trim() || !drafts[key])) drafts[key] = joinDrafts(typed, drafts[key]);
  return { ...kept, drafts, starting: kept.starting.filter((item) => item.id !== id) };
}

/**
 * The drafts as the page shows `showing`. A Start whose session is known now gives it what was
 * typed since; the page draws that at once, so the field that shows this text never lets go of it,
 * not even of a syllable an input method is writing. Only words that come in front of what a visible
 * draft holds wait for `settleDrafts`. A Start left for another session is marked so.
 */
export function followStarts<T extends Drafts>(
  before: T,
  composer: SessionWindowState["composer"],
  showing: string | null,
): T {
  let after = before;
  for (const item of before.starting) {
    const made = startedKey(composer, item.id);
    if (made !== null && !(item.left && made === showing)) after = endStart(after, item.id, made);
    else if (made === null && !item.left && showing !== null && showing !== item.from)
      after = leaveStarts(after, item.id);
  }
  return after;
}

/** The person went on to a session: its composer shows, and the Start (all without `id`) goes on. */
export function leaveStarts<T extends Drafts>(kept: T, id?: string): T {
  const goes = (item: Starting) => !item.left && (id === undefined || item.id === id);
  if (!kept.starting.some(goes)) return kept;
  return {
    ...kept,
    starting: kept.starting.map((item) => (goes(item) ? { ...item, left: true } : item)),
  };
}

/**
 * The drafts after a new state: what came back is in its draft, except `except` (the task of a New
 * Run form that is still there to open again). On the `first` state of a page a text the extension
 * never got comes back too, with `lost` as its reason.
 */
export function settleDrafts(
  before: Drafts,
  composer: SessionWindowState["composer"],
  { first, lost, except }: { first: boolean; lost: string; except: string | null },
): Drafts {
  const outbox = composer.outbox ?? [];
  const known = new Set([...outbox.map((item) => item.id), ...(composer.accepted ?? [])]);
  let after = before;
  if (first)
    for (const item of [...before.sent].reverse())
      if (!known.has(item.id)) after = putBack(after, item.id, item.key, item.text, lost);
  // The oldest is put back last, so it stands first.
  for (const item of [...outbox].reverse())
    if (item.state === "returned" && item.id !== except && !after.taken.includes(item.id))
      after = putBack(after, item.id, draftKeyOf(item), item.text, item.reason);
  // A Start its host took: the session it began has the words. One nobody knows any more, or whose
  // session was never named, leaves them to a new task, where they are seen.
  for (const { id } of after.starting)
    if (composer.accepted?.includes(id) || (first && !known.has(id)))
      after = endStart(after, id, startedKey(composer, id) ?? NEW_TASK);
  if (after.sent.some((item) => known.has(item.id)))
    after = { ...after, sent: after.sent.filter((item) => !known.has(item.id)) };
  return after;
}

/** The sentence beside a text that was not taken. */
export function noteText(note: Note): string {
  return t(note.kind === "start" ? "session.outbox.notStarted" : "session.outbox.notSent", {
    reason: note.reason,
  });
}

/**
 * The lines above the composer: the messages that wait for the end of the selected session's turn,
 * a text its host is slow to answer, and a text that came back to a draft that is not on screen.
 */
export function OutboxLines({
  state,
  selected,
  hidden,
  form,
  send,
  takeBack,
}: {
  state: SessionWindowState;
  selected: Selected | null;
  /** A returned text in the composer's other mode, and how to show it. */
  hidden: { note: Note; show: () => void } | null;
  /** A New Run form whose Run was not taken, while the person types something else. */
  form: { reason: string | null; show: () => void } | null;
  send: Send;
  /** After Take back: the text goes into the composer, and so does the focus. */
  takeBack: () => void;
}) {
  const outbox = state.composer.outbox ?? [];
  const here = (item: OutboxItem) =>
    item.host === selected?.host && item.session === selected.session.id;
  const waiting = outbox.filter((item) => item.state === "waiting" && here(item));
  // The turn of a paused session does not end before the person continues it.
  const effect = selected && messageEffect(selected.session);
  const first =
    effect === "afterContinue" || effect === "continue"
      ? "session.outbox.afterContinue"
      : "session.outbox.waiting";
  const slow = outbox.filter(
    (item) =>
      item.state === "sending" &&
      (item.session === null || here(item)) &&
      (item.reason !== null || state.now - item.at > SLOW_MS),
  );
  if (!waiting.length && !slow.length && !hidden && !form) return null;
  return (
    <ul className="session-outbox" data-scroll aria-label={t("session.outbox")}>
      {slow.map((item) => (
        <li key={item.id} data-state="sending">
          <Icon name="sync" />
          <span className="session-outbox-text" title={item.text}>
            {item.text}
          </span>
          <span className="session-outbox-state" role="status">
            {item.reason ??
              t(item.session === null ? "session.outbox.starting" : "session.outbox.sending")}
          </span>
        </li>
      ))}
      {waiting.map((item, index) => (
        <li key={item.id} data-state={item.reason ? "stuck" : "waiting"}>
          <Icon name={item.reason ? "warning" : "clock"} />
          <span className="session-outbox-text" title={item.text}>
            {item.text}
          </span>
          <span className="session-outbox-state" role={item.reason ? "alert" : undefined}>
            {item.reason
              ? t("session.outbox.notSent", { reason: item.reason })
              : t(index === 0 ? first : "session.outbox.next")}
          </span>
          {item.reason && (
            <Control
              className="link"
              onClick={() => send({ type: "outbox", action: "tryAgain", id: item.id })}
            >
              {t("session.outbox.tryAgain")}
            </Control>
          )}
          <Control
            className="link"
            aria-label={t("session.outbox.takeBackOf", { text: item.text.slice(0, 80) })}
            onClick={() => {
              send({ type: "outbox", action: "takeBack", id: item.id });
              takeBack();
            }}
          >
            {t("session.outbox.takeBack")}
          </Control>
        </li>
      ))}
      {hidden && (
        <li data-state="stuck">
          <Icon name="warning" />
          <span className="session-outbox-state" role="alert">
            {noteText(hidden.note)}
          </span>
          <Control className="link" onClick={hidden.show}>
            {t(hidden.note.kind === "start" ? "session.outbox.showTask" : "session.outbox.show")}
          </Control>
        </li>
      )}
      {form && (
        <li data-state="stuck">
          <Icon name="warning" />
          <span className="session-outbox-state" role="alert">
            {form.reason
              ? t("session.outbox.runNotStarted", { reason: form.reason })
              : t("session.outbox.runKept")}
          </span>
          <Control className="link" onClick={form.show}>
            {t("session.outbox.showRun")}
          </Control>
        </li>
      )}
    </ul>
  );
}
