// English and Korean on the extension side (docs/extension.md section 6.13).
//
// The language is Korean when VS Code's display language is Korean, unless the setting
// `lemon.language` (auto, en, ko) says otherwise; a change applies at once, without a reload.
// Extension strings come from the bundles that scripts/build-l10n.mjs builds into extension/l10n
// (`l10n` in package.json). When the chosen language is VS Code's own, the bundle VS Code loaded
// for the extension (`vscode.l10n.bundle`) is used; otherwise, and for English, which VS Code
// loads no bundle for, the extension reads the matching bundle itself. Both use the same keys and
// the formatter of ./shared/l10n. The webview catalogs are read here too and sent with each
// webview's init message.
//
// The sidebar welcome texts (viewsWelcome) come from package.nls, which VS Code picks by its own
// display language. To follow `lemon.language` instead, the extension sets the context key
// `lemon.uiLanguage` (en or ko) at start and on every change of the setting, and package.json has
// one viewsWelcome entry per language gated by it. The view providers bind their titles to the
// chosen language; other package.json texts follow VS Code's display language.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { Coded } from "./shared/journal";
import {
  type Language,
  type MessageArgs,
  type Messages,
  translate,
  translateCoded,
} from "./shared/l10n";
import type { KeyCommand } from "./shared/messages";

export type { Language, MessageArgs, Messages };
export type LanguageSetting = "auto" | "en" | "ko";

/** The context key that holds the chosen language (`en` or `ko`); the viewsWelcome entries test it. */
export const LANGUAGE_CONTEXT_KEY = "lemon.uiLanguage";

/** The language VS Code shows (`vscode.env.language`, such as `en`, `ko` or `zh-tw`). */
export function languageOf(displayLanguage: string): Language {
  return displayLanguage.toLowerCase().startsWith("ko") ? "ko" : "en";
}

/** `lemon.language` against VS Code's display language. An unknown setting counts as auto. */
export function chooseLanguage(setting: unknown, displayLanguage: string): Language {
  return setting === "en" || setting === "ko" ? setting : languageOf(displayLanguage);
}

/** Where the language files and the two language inputs come from. */
export interface L10nSources {
  /** `vscode.env.language`. */
  displayLanguage(): string;
  /** The value of `lemon.language`. */
  setting(): unknown;
  /** The extension bundle of a language (extension/l10n/bundle.l10n[.ko].json). */
  bundle(language: Language): Messages | undefined;
  /** The webview catalog of a language (extension/l10n/webview.l10n[.ko].json). */
  catalog(language: Language): Messages | undefined;
  /** The bundle VS Code loaded for the extension in its display language (`vscode.l10n.bundle`). */
  loaded(): Messages | undefined;
}

const EMPTY: Messages = Object.freeze({});

export class L10n {
  private current: Language;
  private readonly listeners = new Set<(language: Language) => void>();

  constructor(private readonly sources: L10nSources) {
    this.current = chooseLanguage(sources.setting(), sources.displayLanguage());
  }

  get language(): Language {
    return this.current;
  }

  /** Reads the setting again. Returns true, and tells every listener, when the language changed. */
  refresh(): boolean {
    const next = chooseLanguage(this.sources.setting(), this.sources.displayLanguage());
    if (next === this.current) return false;
    this.current = next;
    for (const listener of [...this.listeners]) listener(next);
    return true;
  }

  onDidChange(listener: (language: Language) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** The extension bundle of the chosen language. */
  bundle(): Messages {
    if (this.current === languageOf(this.sources.displayLanguage())) {
      const loaded = this.sources.loaded();
      if (loaded && Object.keys(loaded).length > 0) return loaded;
    }
    return this.sources.bundle(this.current) ?? EMPTY;
  }

  /** The text of an extension string in the chosen language (English when the key is missing there). */
  t(key: string, args?: MessageArgs): string {
    return translate(this.bundle(), this.english(), key, args, this.current);
  }

  /**
   * A host sentence in the chosen language: the text of its code from the bundle, else from the
   * webview catalog, else the host's English text.
   */
  coded(coded: Coded): string {
    const messages = { ...this.catalogOf(this.current), ...this.bundle() };
    return translateCoded(messages, coded, this.current);
  }

  /**
   * The webview catalog of the chosen language, with English for any key it lacks, and the refusals
   * of the host: a page says one inside a sentence of its own (why an agent of a Run did not start).
   */
  catalog(): Messages {
    const refusals = Object.entries(this.bundle()).filter(([key]) => key.includes(".refused."));
    return {
      ...this.catalogOf("en"),
      ...Object.fromEntries(refusals),
      ...this.catalogOf(this.current),
    };
  }

  private english(): Messages {
    return this.sources.bundle("en") ?? EMPTY;
  }

  private catalogOf(language: Language): Messages {
    return this.sources.catalog(language) ?? EMPTY;
  }
}

/** The labels of the default keys of section 6.10, for the key hint bar and button labels. */
export function keyLabels(platform: string): Record<KeyCommand | "open", string> {
  const mac = platform === "darwin";
  const alt = (key: string) => (mac ? "⌥" + key : "Alt+" + key);
  const enter = mac ? "⌃↩" : "Ctrl+Enter";
  return {
    approve: alt("A"),
    deny: alt("D"),
    send: enter,
    pause: alt("P"),
    stop: alt("X"),
    newTask: alt("N"),
    previousSession: alt("↑"),
    nextSession: alt("↓"),
    map: alt("M"),
    nextArea: "F6",
    retry: alt("R"),
    revert: enter,
    find: mac ? "⌃F" : "Ctrl+F",
    open: mac ? "⌘⌥L" : "Ctrl+Alt+L",
  };
}

const FILES: Record<"bundle" | "catalog", Record<Language, string>> = {
  bundle: { en: "bundle.l10n.json", ko: "bundle.l10n.ko.json" },
  catalog: { en: "webview.l10n.json", ko: "webview.l10n.ko.json" },
};

/** Reads a language file once; a missing or broken file is an empty one, and is logged. */
export function fileSources(
  folder: string,
  displayLanguage: () => string,
  setting: () => unknown,
  loaded: () => Messages | undefined,
  log: (line: string) => void,
): L10nSources {
  const cache = new Map<string, Messages | undefined>();
  const read = (name: string): Messages | undefined => {
    if (cache.has(name)) return cache.get(name);
    let messages: Messages | undefined;
    try {
      const data: unknown = JSON.parse(readFileSync(join(folder, name), "utf8"));
      if (typeof data === "object" && data !== null && !Array.isArray(data)) {
        messages = data as Messages;
      }
    } catch (error) {
      log(
        `LEMON could not read ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    cache.set(name, messages);
    return messages;
  };
  return {
    displayLanguage,
    setting,
    loaded,
    bundle: (language) => read(FILES.bundle[language]),
    catalog: (language) => read(FILES.catalog[language]),
  };
}

/**
 * Keeps the context key of the chosen language current: set now, and again on each change.
 * `setContext` is `vscode.commands.executeCommand("setContext", key, value)` in the extension.
 */
export function bindLanguageContext(
  l10n: L10n,
  setContext: (key: string, value: Language) => unknown,
): { dispose(): void } {
  setContext(LANGUAGE_CONTEXT_KEY, l10n.language);
  return l10n.onDidChange((language) => setContext(LANGUAGE_CONTEXT_KEY, language));
}

type TitledView = { title?: string; description?: string };
const boundViews = new WeakMap<L10n, Map<string, TitledView>>();

/** Binds a TreeView or WebviewView to catalog keys immediately and on each language change. Dispose with the view. */
export function bindLocalizedTitle(
  l10n: L10n,
  view: TitledView,
  titleKey: string,
  descriptionKey?: string,
  args?: MessageArgs,
): vscode.Disposable {
  const update = () => {
    view.title = l10n.t(titleKey, args);
    if (descriptionKey !== undefined) view.description = l10n.t(descriptionKey, args);
  };
  update();
  const listener = l10n.onDidChange(update);
  const views = boundViews.get(l10n) ?? new Map<string, TitledView>();
  boundViews.set(l10n, views);
  views.set(titleKey, view);
  return new vscode.Disposable(() => {
    listener.dispose();
    if (views.get(titleKey) === view) views.delete(titleKey);
  });
}

/** Reads the actual VS Code view title for the extension-host tests. */
export function boundViewTitle(l10n: L10n, titleKey: string): string | undefined {
  return boundViews.get(l10n)?.get(titleKey)?.title;
}

/** The L10n of the running extension, following `lemon.language` without a reload. */
export function createL10n(
  context: vscode.ExtensionContext,
  log: (line: string) => void,
): { l10n: L10n; disposable: vscode.Disposable } {
  const l10n = new L10n(
    fileSources(
      join(context.extensionPath, "l10n"),
      () => vscode.env.language,
      () => vscode.workspace.getConfiguration("lemon").get<string>("language", "auto"),
      () => vscode.l10n.bundle,
      log,
    ),
  );
  const languageContext = bindLanguageContext(l10n, (key, value) => {
    void Promise.resolve(vscode.commands.executeCommand("setContext", key, value)).catch(
      (error: unknown) =>
        log(
          `LEMON could not set ${key}: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  });
  const watch = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("lemon.language")) l10n.refresh();
  });
  return { l10n, disposable: vscode.Disposable.from(watch, languageContext) };
}
