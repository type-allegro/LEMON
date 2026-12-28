import { useNow } from "../../base/index.ts";
import { Drawn } from "../../common/asks/words.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { dayStart, timeText } from "../timeline/calc/index.ts";
import { whenText, wordsIn } from "./ledger.ts";

/** The words of a decision, as the card of a plan shows those it keeps. */
export const Said = ({ children }: { children: string }) => <Drawn words={wordsIn(children)} />;

/** Writes a time for a column. It is another function when the day or the language changes. */
export function useWhen(): (at: number) => string {
  const language = useLanguage();
  const today = useNow(dayStart);
  return (at) => whenText(at, today, language);
}

/** The same to the minute, in a sentence: `at 14:21`, `on 3 Dec, 10:40`; `bare` without the word. */
export function useMoment(): (at: number, bare?: boolean) => string {
  const when = useWhen();
  const today = useNow(dayStart);
  return (at, bare = false) => {
    const time = timeText(at);
    if (dayStart(at) === today) return bare ? time : t("decisions.time", { time });
    const day = when(at);
    return t(bare ? "decisions.moment" : "decisions.day", { day, time });
  };
}
