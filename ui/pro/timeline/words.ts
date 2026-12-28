// What the timeline and the list of events say of an event, a clip and a track (docs/desktop.md
// sections 12.5 and 14.6).
import type { AppEvent } from "../../../shared/app.ts";
import { AGENTS, NAME, duration } from "../../base/index.ts";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { nameFrom } from "../data/names.ts";
import {
  clipKindOf,
  momentText,
  type ClipKind,
  type DrawnClip,
  type EventKind,
  type TrackRow,
  type Who,
} from "./calc/index.ts";

export const kindWord = (kind: EventKind | ClipKind): string => t(`timeline.kind.${kind}`);

export function whoWord(who: Who): string {
  if (who === "person") return t("timeline.person");
  return who === "other" ? NAME : AGENTS[who].name;
}

const CLIP_KINDS = ["read", "plan", "edit", "check", "run", "bench", "merge", "wait"] as const;
/** The width of a letter of these words at 11 px, as the drafts count with it. */
const LETTER_PX = { en: 6.2, ko: 11 };

/** The width of each word on a clip. */
export function wordWidths(): Record<ClipKind, number> {
  const letter = LETTER_PX[currentLanguage()];
  const widths = CLIP_KINDS.map((kind) => [kind, kindWord(kind).length * letter] as const);
  return Object.fromEntries(widths) as Record<ClipKind, number>;
}

/** The kind of a clip and how it went, for the ones that say so with a picture. */
export function clipWord({ kind, mark }: Pick<DrawnClip, "kind" | "mark">): string {
  const word = kindWord(kind);
  return mark === null ? word : t(`timeline.check.${mark}`, { kind: word });
}

/** What stands behind the name of a track: how long it does what it does, or how it ended. */
export function headWord(
  {
    state,
    since,
    ended,
    merged,
    cut,
  }: Pick<TrackRow, "state" | "since" | "ended" | "merged" | "cut">,
  shown: number,
  now: number,
): string {
  if (state === "ahead") return "";
  if (state === "stopped") return t("timeline.stopped");
  if (state !== "ended") return since === null ? "" : duration(Math.max(0, shown - since));
  if (merged) return t("timeline.onMain");
  if (cut) return t("timeline.stopped");
  return ended === null ? "" : momentText(ended, currentLanguage(), now);
}

/** An event in the row of the list. A decision that an agent took for the person is an assumption. */
export function eventWord(event: AppEvent): string {
  const { kind, text } = event;
  if (kind === "decision" && !text.code.startsWith("event.decision."))
    return t("timeline.assumption");
  return kindWord(clipKindOf(event) ?? kind);
}

/**
 * What an event says. The words of a person or of an agent are read as everywhere else: without the
 * marks of their code. A command stays as it ran.
 */
export const textOf = (event: AppEvent): string =>
  event.text.code === "event.line" && !isCode(event) ? nameFrom(tc(event.text)) : tc(event.text);

const DEEDS: ReadonlySet<EventKind> = new Set(["read", "edit", "check", "run"]);

/**
 * Why something that an agent did brought nothing: it failed, or it was not let through. The text of
 * a check that was stopped says so itself.
 */
export function failureOf({ kind, ok, denied, text }: AppEvent): "failed" | "denied" | null {
  if (ok !== false || !DEEDS.has(kind) || text.code.startsWith("event.check.")) return null;
  return denied ? "denied" : "failed";
}

/** Whether nobody told how a check ended that is over. */
export function isUntold({ kind, ok, until }: AppEvent): boolean {
  return kind === "check" && ok === null && until !== null;
}

/** The words at the pointer: when it was, what it was and how it ended, and its text. */
export function tipOf(event: AppEvent, count: number, now: number): string {
  const kind = eventWord(event);
  const end = failureOf(event) ?? (isUntold(event) ? "untold" : null);
  const args = {
    time: momentText(event.at, currentLanguage(), now),
    kind: end ? t(`timeline.check.${end}`, { kind }) : kind,
    text: textOf(event),
  };
  return count > 1
    ? t("timeline.tip.more", { ...args, count: count - 1 })
    : t("timeline.tip", args);
}

const COMMANDS: ReadonlySet<EventKind> = new Set(["read", "edit", "check", "run", "wait"]);

/**
 * Whether the text of an event is a path or a command, which the host passes on as it stands. A
 * question of an agent comes the same way and is a sentence.
 */
export const isCode = ({ kind, text }: AppEvent): boolean =>
  text.code === "event.line" && COMMANDS.has(kind) && !/[?？]$/.test(text.text);
