// What stands on the buttons of the workbench in both languages, from the texts of the page itself.
import type { Language } from "../../../shared/l10n.ts";
import { time } from "../../../ui/l10n/time.ts";
import type { Finding } from "../measure.ts";
import type { Page } from "./open.ts";

/** The text of a key without a number in it. */
export function word(language: Language, key: keyof typeof time): string {
  const text = time[key][language === "en" ? 0 : 1];
  if (typeof text !== "string") throw new Error(`${key} has a number`);
  return text;
}

export const tab = (page: Page, language: Language, key: keyof typeof time) =>
  page.getByRole("tab", { name: new RegExp(`^${word(language, key)}`) });
export const button = (page: Page, language: Language, key: keyof typeof time) =>
  page.getByRole("button", { name: word(language, key), exact: true });

/** The time on screen, in the bar. */
export const clock = (page: Page): Promise<string> => page.locator(".tl-tcd").innerText();

/** Leaves an earlier moment: the scene of one opens there. */
export async function toNow(page: Page, language: Language): Promise<void> {
  const back = page
    .locator(".tl-trs")
    .getByRole("button", { name: word(language, "time.past.back"), exact: true })
    .last();
  if ((await back.count()) > 0 && (await back.isEnabled())) await back.click();
}

/** Goes back from now, event by event, until the bar shows this time. */
export async function backTo(page: Page, language: Language, time: string): Promise<void> {
  await toNow(page, language);
  for (let left = 90; left > 0 && (await clock(page)) !== time; left -= 1)
    await button(page, language, "time.move.before").click();
  if ((await clock(page)) !== time) throw new Error(`Nothing happened at ${time}`);
}

/**
 * A button that is off is dimmed on purpose, as the reference has it, and so is on the board what came
 * after the moment that is shown.
 */
export const QUIET = ":disabled, [aria-disabled='true'], .tl-clip-pale";

/**
 * The colours of the reference miss 4.5 to 1 by less than a hundredth for a comment on an added line in
 * the dark theme. In the pictures of a Mac with Apple’s processor the same colours come to 4.48. The
 * colours are not the parts’ to change (tests/ui/kit/kit.test.mjs).
 */
const MISSED = process.platform === "darwin" && process.arch === "arm64" ? "4.48 " : "4.50 ";
const isComment = ({ what, detail }: Finding, theme: string): boolean =>
  theme === "dark" && what.startsWith("// ") && detail.startsWith(MISSED);

/**
 * The mark of a check on the board is a thick icon of 10 px in a ring of its own colour: most of what
 * the measure takes for its ground is the mark itself. It is the colour of the text on that of the page.
 */
const isCheckMark = ({ what, detail }: Finding): boolean =>
  detail.endsWith("(icon)") && /^\d{1,2}:\d{2} .*\d+\/\d+$/.test(what);

export const isKnown = (finding: Finding, theme: string): boolean =>
  finding.kind === "contrast" && (isComment(finding, theme) || isCheckMark(finding));
