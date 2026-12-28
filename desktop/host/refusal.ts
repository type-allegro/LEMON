// The sentence of a host's refusal in the person's language (docs/extension.md section 6.13). The
// host sends its English sentence and, for a refusal a person reads, `data.coded` with the code
// and arguments of the catalogs.
import type { Coded } from "../../shared/journal.ts";

type Say = (coded: Coded) => string;

const english: Say = (coded) => coded.text;
let say: Say = english;

/** How a coded sentence reads in the chosen language: set when the app starts and when it changes. */
export function sayRefusalsWith(next: Say | null): void {
  say = next ?? english;
}

function isCoded(value: unknown): value is Coded {
  if (typeof value !== "object" || value === null) return false;
  const { code, args } = value as Record<string, unknown>;
  return typeof code === "string" && typeof args === "object" && args !== null;
}

/** The code of a refusal with its arguments, no code for an error only a program can cause. */
export function refusalOf(data: Record<string, unknown>): Pick<Coded, "args"> & {
  code: string | null;
} {
  return isCoded(data.coded) ? data.coded : { code: null, args: {} };
}

/** The code of a failed call's refusal, from this computer's host or from desktop's. */
export function codeOf(error: unknown): string | null {
  const { code, data } = (error ?? {}) as { code?: unknown; data?: unknown };
  if (typeof code === "string") return code;
  return typeof data === "object" && data !== null
    ? refusalOf(data as Record<string, unknown>).code
    : null;
}

/**
 * A sentence of the window's own that reaches the person as the message of an error: the entry
 * of its code in the person's language, and its English where no language is chosen yet.
 */
export function inWords(code: string, text: string, args: Coded["args"] = {}): string {
  return refusalText({ coded: { code, args } }, text);
}

/** The English of the sentences last said in another language, for the log. */
const originals = new Map<string, string>();
const ORIGINALS_KEPT = 100;

/** What the person reads of `error`: the sentence of its code, else the host's English text. */
export function refusalText(data: Record<string, unknown>, message: string): string {
  if (!isCoded(data.coded)) return message;
  const said = say({ code: data.coded.code, args: data.coded.args, text: message }) || message;
  originals.delete(said);
  if (said !== message) originals.set(said, message);
  if (originals.size > ORIGINALS_KEPT) originals.delete(originals.keys().next().value as string);
  return said;
}

/** A line of the log, which is in English: an error's sentence as it was before it was said. */
export function inEnglish(line: string): string {
  let text = line;
  for (const [said, original] of originals) text = text.replaceAll(said, () => original);
  return text;
}
