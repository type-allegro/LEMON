// The one t(key, args) of the webviews (docs/extension.md section 6.13). The catalog of the chosen
// language arrives with the init message (section 23.2) and is replaced when the person changes
// `lemon.language`; components never contain a literal UI string. The message format (plural
// forms, numbers, dates, Korean particles such as `{by|이/가}`) is ../src/shared/l10n.ts, the same
// as on the extension side. A time is a `{time, time}` of Unix milliseconds, written in the local
// time zone; the host's UTC text is only for logs and the CLI.
import {
  format,
  type Language,
  type MessageArgs,
  type Messages,
  translate,
  translateCoded,
} from "../src/shared/l10n";
import type { Coded } from "../src/shared/journal";

export type { Language, MessageArgs, Messages };

let language: Language = "en";
let catalog: Messages = {};
let keys: Readonly<Record<string, string>> = {};

/** Sets the language, catalog and key labels of an init message. */
export function setCatalog(
  next: Language,
  messages: Messages,
  labels: Readonly<Record<string, string>> = {},
): void {
  language = next;
  catalog = messages;
  keys = labels;
}

export function currentLanguage(): Language {
  return language;
}

/** The text of `key` in the chosen language, with its arguments filled; the key itself when the catalog lacks it. */
export function t(key: string, args?: MessageArgs): string {
  return translate(catalog, {}, key, args, language);
}

/** A host sentence: the text of its code, or the host's English text for a code the catalog lacks. */
export function tc(coded: Coded): string {
  return translateCoded(catalog, coded, language);
}

/** The label of a LEMON key (`Alt+A`), as the extension sent it. */
export function keyLabel(command: string): string {
  return keys[command] ?? "";
}

/** A number in the chosen language (Intl.NumberFormat). */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language, options).format(value);
}

/** A time or date in the chosen language (Intl.DateTimeFormat). */
export function formatDate(at: number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(language, options).format(at);
}

/** Fills a template that is not in the catalog (a host text that is already localized). */
export function fill(template: string, args?: MessageArgs): string {
  return format(template, args, language);
}
