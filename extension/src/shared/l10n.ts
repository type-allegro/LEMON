// The message format of LEMON's English and Korean text (docs/extension.md section 6.13), shared by
// the extension and the webviews so both format a key the same way. Pure: no VS Code, no DOM.
//
// A message is a template with placeholders:
//   {name}            the argument; a number is written with Intl.NumberFormat of the language
//   {name, raw}       the argument as it is (IDs, years, process numbers)
//   {name, percent}   a fraction 0..1 as a percentage
//   {name, date}      Unix milliseconds as a date, {name, time} as a time (./time, the one time
//                     format of every page), {name, datetime} as both
//   {name|이/가}      Korean text: the argument as {name} writes it, then the particle that follows its
//                     last sound (이/가, 을/를, 은/는, 와/과, 으로/로 and more: ./particle)
// Plural forms are keys of their own, `<key>#=<n>` for an exact count, then `<key>#<category>`
// with the category of Intl.PluralRules for `args.count`, then `<key>#other`. Korean needs only
// `#other`; English usually has `#one` and `#other`.
//
// An argument may be a coded sentence of the host itself: it is written in the same language, then
// fills its placeholder like a text.
import type { Coded } from "./journal";
import { particle } from "./particle";
import { timeOfDay } from "./time";

export type Language = "en" | "ko";
export const LANGUAGES: readonly Language[] = ["en", "ko"];
export type MessageArgs = Readonly<Record<string, string | number | Coded>>;
export type Messages = Readonly<Record<string, string>>;

/** The base key of a plural form: `files#other` is a form of `files`. */
export function baseKey(key: string): string {
  const at = key.indexOf("#");
  return at < 0 ? key : key.slice(0, at);
}

/** The key that holds the text of `key` for these arguments, or null when there is none. */
export function messageKey(
  messages: Messages,
  key: string,
  args: MessageArgs | undefined,
  language: Language,
): string | null {
  const count = args?.count;
  if (typeof count === "number") {
    const exact = `${key}#=${count}`;
    if (exact in messages) return exact;
    const form = `${key}#${new Intl.PluralRules(language).select(count)}`;
    if (form in messages) return form;
    if (`${key}#other` in messages) return `${key}#other`;
  }
  if (key in messages) return key;
  if (`${key}#other` in messages) return `${key}#other`;
  return null;
}

const PLACEHOLDER =
  /\{([A-Za-z_][A-Za-z0-9_]*)(?:,\s*(raw|percent|date|time|datetime)|\|([^{}|/\s]+\/[^{}|/\s]+))?\}/g;

/** The text a `{name}` placeholder writes for a value, with its style. */
function write(
  value: string | number | Coded,
  style: string | undefined,
  language: Language,
): string {
  if (typeof value === "object") return value.text;
  if (typeof value === "string" || style === "raw") return String(value);
  switch (style) {
    case "percent":
      return new Intl.NumberFormat(language, { style: "percent" }).format(value);
    case "date":
      return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(value);
    case "time":
      return timeOfDay(value, language);
    case "datetime":
      return new Intl.DateTimeFormat(language, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(value);
    default:
      return new Intl.NumberFormat(language).format(value);
  }
}

/** Fills the placeholders of a template. A placeholder without its argument stays as it is. */
export function format(
  template: string,
  args: MessageArgs | undefined,
  language: Language,
): string {
  if (!args) return template;
  return template.replace(
    PLACEHOLDER,
    (whole, name: string, style: string | undefined, pair: string | undefined) => {
      const value = args[name];
      if (value === undefined || value === null) return whole;
      const text = write(value, style, language);
      return pair === undefined ? text : text + particle(text, pair);
    },
  );
}

/** The arguments with each coded sentence among them in `language`. */
function said(
  messages: Messages,
  args: MessageArgs | undefined,
  language: Language,
): MessageArgs | undefined {
  if (!args || !Object.values(args).some((value) => typeof value === "object" && value !== null))
    return args;
  return Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      typeof value === "object" && value !== null
        ? translateCoded(messages, value, language)
        : value,
    ]),
  );
}

/**
 * The text of `key` in `messages`, else in `fallback` (English), formatted for `language`; the key
 * itself when neither has it.
 */
export function translate(
  messages: Messages,
  fallback: Messages,
  key: string,
  args: MessageArgs | undefined,
  language: Language,
): string {
  const own = messageKey(messages, key, args, language);
  if (own !== null) return format(messages[own] ?? key, said(messages, args, language), language);
  const english = messageKey(fallback, key, args, "en");
  if (english !== null) return format(fallback[english] ?? key, said(fallback, args, "en"), "en");
  return key;
}

/** A host sentence in `language`: the text of its code, or the host's English text for a code it does not know. */
export function translateCoded(messages: Messages, coded: Coded, language: Language): string {
  const own = messageKey(messages, coded.code, coded.args, language);
  return own === null
    ? coded.text
    : format(messages[own] ?? coded.text, said(messages, coded.args, language), language);
}
