// The words of the time board.
import { timeOfDay } from "../../../shared/time.ts";
import type { AppEvent } from "../../../shared/app.ts";
import { minutesCount } from "../../kit/time.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { whereText } from "../../where/index.ts";
import type { Does, Piece } from "./pieces.ts";
import { MINUTE } from "./seen.ts";

const times = new Map<string, string>();
/** The minutes of some days. */
const MOST = 5000;

/** A moment as a time of day. A board says hundreds of them in each picture, so each is made once. */
export function clock(at: number): string {
  const language = currentLanguage();
  const minute = Math.floor(at / MINUTE);
  const key = `${language}${minute}`;
  const known = times.get(key);
  if (known !== undefined) return known;
  if (times.size >= MOST) times.clear();
  const text = timeOfDay(minute * MINUTE, language);
  times.set(key, text);
  return text;
}

/** From here on a span is said in hours. */
const HOURS_FROM = 90;

/** How much is seen: `50분`, `2.5시간`. */
export const spanWord = (minutes: number): string =>
  minutes >= HOURS_FROM
    ? t("board.hours", { hours: Math.round(minutes / 6) / 10 })
    : minutesCount(minutes);

/** How long a step to do is expected to take. */
export const aboutWord = (ms: number): string =>
  t("board.about", { minutes: Math.max(1, Math.round(ms / MINUTE)) });

/** That an undo set a step back, the longest first: what has no room gives way to the next one. */
export function undoneWords(at: number): readonly [string, ...string[]] {
  const time = clock(at);
  return [t("kit.undone.at", { time }), t("kit.undone.time", { time }), t("kit.undone.word")];
}

/** What a clip is, for the pointer and for a screen reader. */
export function pieceWords(
  { look, name, from, to, undone = null, place }: Piece,
  now: number,
): string {
  const state =
    look === "asks"
      ? t("board.waiting")
      : look === "ahead" || look === "dropped"
        ? t("kit.source.estimate")
        : null;
  const time = look === "end" ? clock(from) : `${clock(from)} ~ ${clock(to ?? now)}`;
  const back = undone !== null && undoneWords(undone)[0];
  // That its computer is away is a sentence, and says why nothing happens at a press.
  const [on, away] = place
    ? place.away === null
      ? [whereText(place)]
      : ["", whereText(place)]
    : [];
  const words = [name, on, back, state, time].filter(Boolean).join(", ");
  return away ? `${words}. ${away}` : words;
}

export function doesWord(does: Does): string {
  if (does === "works") return t("kit.state.doing");
  if (does === "waits") return t("kit.state.waiting");
  if (does === "stopped" || does === "limit" || does === "done") return t(`kit.state.${does}`);
  return t(`board.does.${does}`);
}

/** The result of a check. Its output does not always say how many tests ran. */
export const checkWord = ({ tests, ok }: Pick<AppEvent, "tests" | "ok">): string =>
  tests
    ? t("board.check.count", { ...tests })
    : t(ok === false ? "board.does.failed" : "board.checks");
