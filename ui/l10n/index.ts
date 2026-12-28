// Every text the person reads, in English and in Korean, for the window and for the main process.
// host.json has the engine's sentences by their code; each area of the app has a file of its own
// beside it, for the window's texts and for the sentences of the host's module. `t` accepts only a key that exists. No text stands in a component.
import {
  translate,
  translateCoded,
  type Language,
  type MessageArgs,
  type Messages,
} from "../../shared/l10n.ts";
import type { Coded } from "../../shared/journal.ts";
import { messagesOf, type Texts } from "../../shared/texts.ts";
import { app } from "./app.ts";
import { asks } from "./asks.ts";
import { calls } from "./calls.ts";
import { changes } from "./changes.ts";
import { checks } from "./checks.ts";
import { connect } from "./connect.ts";
import { decisions } from "./decisions.ts";
import host from "./host.json" with { type: "json" };
import { lite } from "./lite.ts";
import { map } from "./map.ts";
import { parts } from "./parts.ts";
import { plan } from "./plan.ts";
import { pro } from "./pro.ts";
import { runs } from "./runs.ts";
import { setup } from "./setup.ts";
import { start } from "./start.ts";
import { timeline } from "./timeline.ts";
import { work } from "./work.ts";

export type { Language, MessageArgs };

const areas = {
  ...app,
  ...asks,
  ...calls,
  ...changes,
  ...checks,
  ...connect,
  ...decisions,
  ...lite,
  ...map,
  ...parts,
  ...plan,
  ...pro,
  ...runs,
  ...setup,
  ...start,
  ...timeline,
  ...work,
};
export type Key = keyof typeof areas | keyof typeof host;

const all: Texts = { ...(host as unknown as Texts), ...areas };
const catalogs: Record<Language, Messages> = { en: messagesOf(all, 0), ko: messagesOf(all, 1) };

let language: Language = "en";
const listeners = new Set<() => void>();

/** The language of every text from now on. */
export function setLanguage(next: Language): void {
  if (next === language) return;
  language = next;
  for (const listener of listeners) listener();
}

export const currentLanguage = (): Language => language;

/** Calls `listener` when the language changes; returns how to stop. */
export function onLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The text of `key` in the chosen language, with its arguments filled. */
export function t(key: Key, args?: MessageArgs): string {
  return translate(catalogs[language], catalogs.en, key, args, language);
}

/** A sentence of the host: the text of its code, or the host's English for a code not known here. */
export function tc(coded: Coded): string {
  return translateCoded(catalogs[language], coded, language);
}

/** A number as the chosen language writes it. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language, options).format(value);
}

/** A time or a date as the chosen language writes it. */
export function formatDate(at: number, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(language, options).format(at);
}
