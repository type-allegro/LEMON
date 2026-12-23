// The words of a file's row about the prompt its edits were made for (docs/extension.md section 13.1).
import type { ChangeEdit } from "../../src/shared/changes";
import { timeOfDay } from "../../src/shared/time";
import { currentLanguage, t } from "../l10n";

/**
 * `Prompt 14:02 "Add monthly budget limits…"`: when it was given, not when the file was edited.
 * Without `words` the time alone; without a time, as from an older host, the words alone; null when
 * nothing is known of a prompt, as of an edit the person made.
 */
export function promptLine(edit: ChangeEdit, words: string | null): string | null {
  const asked = edit.asked ?? null;
  if (asked === null) return words ? t("changes.row.promptUntimed", { text: words }) : null;
  const time = timeOfDay(asked, currentLanguage());
  return words
    ? t("changes.row.prompt", { time, text: words })
    : t("changes.row.promptShort", { time });
}
