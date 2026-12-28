// How the app keeps its texts: one entry per key with the English and the Korean, each a sentence or
// its plural forms. The message format of a sentence is the one of ./l10n.ts. Pure: no DOM.
import type { Messages } from "./l10n.ts";

/** A sentence, or its forms: `=0` for an exact count, `one` and `other` of Intl.PluralRules. */
export type Sentence = string | Readonly<Record<string, string>>;
export type Pair = readonly [english: Sentence, korean: Sentence];
export type Texts = Readonly<Record<string, Pair>>;

/** One language of `texts` with each plural form as a key of its own, `<key>#<form>`. */
export function messagesOf(texts: Texts, side: 0 | 1): Messages {
  const out: Record<string, string> = {};
  for (const [key, pair] of Object.entries(texts)) {
    const sentence = pair[side];
    if (typeof sentence === "string") out[key] = sentence;
    else for (const [form, text] of Object.entries(sentence)) out[`${key}#${form}`] = text;
  }
  return out;
}
