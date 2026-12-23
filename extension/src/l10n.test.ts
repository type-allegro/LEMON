// W17 (docs/extension.md section 6.14): the language follows VS Code and `lemon.language`, the
// chosen catalog and bundle are used, a known host code shows the Korean text and an unknown one
// the host's English text. Also the shared message format and the shipped language files.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  L10n,
  LANGUAGE_CONTEXT_KEY,
  bindLanguageContext,
  bindLocalizedTitle,
  boundViewTitle,
  chooseLanguage,
  keyLabels,
  languageOf,
  type L10nSources,
} from "./l10n";
import type { Coded } from "./shared/journal";
import { PARTICLE_PAIRS } from "./shared/particle";
import {
  format,
  messageKey,
  translate,
  translateCoded,
  type Language,
  type Messages,
} from "./shared/l10n";

const BUNDLES: Record<Language, Messages> = {
  en: {
    "view.map": "Project Map",
    "view.map.description": "Workspace {name}",
    "statusbar.running#one": "{count} running",
    "statusbar.running#other": "{count} running",
    "revert.refused.laterEdit": "Refused: {path} changed after this edit, at lines {lines}.",
    "common.windowTitle": "LEMON",
    "common.onlyEnglish": "Only in English",
  },
  ko: {
    "view.map": "프로젝트 맵",
    "view.map.description": "워크스페이스 {name}",
    "statusbar.running#other": "{count}개 실행 중",
    "revert.refused.laterEdit":
      "되돌리지 않았습니다: 이 수정 뒤에 {path}의 {lines}번째 줄이 바뀌었습니다.",
    "common.windowTitle": "LEMON",
  },
};
const CATALOGS: Record<Language, Messages> = {
  en: { "session.title": "Sessions", "risk.network": "Network command" },
  ko: { "session.title": "세션", "risk.network": "네트워크 명령" },
};

function sources(display: string, setting: { value: unknown }, loaded?: Messages): L10nSources {
  return {
    displayLanguage: () => display,
    setting: () => setting.value,
    bundle: (language) => BUNDLES[language],
    catalog: (language) => CATALOGS[language],
    loaded: () => loaded,
  };
}

const refusal: Coded = {
  code: "revert.refused.laterEdit",
  args: { path: "src/a.ts", lines: "3–5" },
  text: "Refused: src/a.ts changed after this edit, at lines 3–5.",
};

describe("W17 the language of LEMON", () => {
  it("follows VS Code's display language when lemon.language is auto", () => {
    expect(chooseLanguage("auto", "ko")).toBe("ko");
    expect(chooseLanguage("auto", "en")).toBe("en");
    expect(chooseLanguage("auto", "zh-tw")).toBe("en");
    expect(chooseLanguage(undefined, "ko")).toBe("ko");
    expect(languageOf("KO")).toBe("ko");
  });

  it("lets lemon.language override VS Code in both directions", () => {
    expect(chooseLanguage("ko", "en")).toBe("ko");
    expect(chooseLanguage("en", "ko")).toBe("en");
    expect(chooseLanguage("fr", "ko")).toBe("ko");
  });

  it("uses the catalog and bundle of the chosen language", () => {
    const ko = new L10n(sources("en", { value: "ko" }));
    expect(ko.language).toBe("ko");
    expect(ko.catalog()["session.title"]).toBe("세션");
    expect(ko.t("statusbar.running", { count: 4 })).toBe("4개 실행 중");
    const en = new L10n(sources("ko", { value: "en" }));
    expect(en.language).toBe("en");
    expect(en.catalog()["session.title"]).toBe("Sessions");
    expect(en.t("statusbar.running", { count: 1 })).toBe("1 running");
  });

  it("takes the bundle VS Code loaded when the chosen language is VS Code's own", () => {
    const loaded = { "common.windowTitle": "LEMON (VS Code)" };
    expect(new L10n(sources("ko", { value: "auto" }, loaded)).t("common.windowTitle")).toBe(
      "LEMON (VS Code)",
    );
    // With lemon.language set against VS Code, the extension reads the other bundle itself.
    expect(new L10n(sources("ko", { value: "en" }, loaded)).t("common.windowTitle")).toBe("LEMON");
  });

  it("falls back to English for a key the Korean bundle lacks, and to the key for an unknown one", () => {
    const ko = new L10n(sources("ko", { value: "auto" }));
    expect(ko.t("common.onlyEnglish")).toBe("Only in English");
    expect(ko.t("common.unknown")).toBe("common.unknown");
  });

  it("shows a host refusal with a known code in Korean and an unknown code in the host's English", () => {
    const ko = new L10n(sources("ko", { value: "auto" }));
    expect(ko.coded(refusal)).toBe(
      "되돌리지 않았습니다: 이 수정 뒤에 src/a.ts의 3–5번째 줄이 바뀌었습니다.",
    );
    expect(ko.coded({ ...refusal, code: "revert.refused.unknownReason" })).toBe(refusal.text);
    // A code the webview catalogs hold is found too.
    expect(ko.coded({ code: "risk.network", args: {}, text: "Network command" })).toBe(
      "네트워크 명령",
    );
    const en = new L10n(sources("ko", { value: "en" }));
    expect(en.coded(refusal)).toBe(refusal.text);
  });

  it("gives a page the host's refusals, which it says inside a sentence of its own", () => {
    const ko = new L10n(sources("ko", { value: "auto" }));
    const failed = {
      code: "run.attempt.startFailed",
      args: { reason: refusal },
      text: `Codex could not start: ${refusal.text}`,
    };
    const messages = {
      ...ko.catalog(),
      "run.attempt.startFailed": "시작하지 못했습니다: {reason}",
    };
    expect(translateCoded(messages, failed, "ko")).toBe(
      "시작하지 못했습니다: 되돌리지 않았습니다: 이 수정 뒤에 src/a.ts의 3–5번째 줄이 바뀌었습니다.",
    );
    // The rest of the extension's own texts stay with it.
    expect(ko.catalog()["view.map"]).toBeUndefined();
  });

  it("applies a change of lemon.language without a reload and tells its listeners", () => {
    const setting = { value: "auto" as unknown };
    const l10n = new L10n(sources("en", setting));
    const seen: Language[] = [];
    const listener = l10n.onDidChange((language) => seen.push(language));
    expect(l10n.refresh()).toBe(false);
    setting.value = "ko";
    expect(l10n.refresh()).toBe(true);
    expect(l10n.t("statusbar.running", { count: 2 })).toBe("2개 실행 중");
    expect(l10n.catalog()["session.title"]).toBe("세션");
    listener.dispose();
    setting.value = "en";
    expect(l10n.refresh()).toBe(true);
    expect(seen).toEqual(["ko"]);
  });

  it("labels the keys of section 6.10 for each platform", () => {
    expect(keyLabels("linux")).toMatchObject({
      approve: "Alt+A",
      send: "Ctrl+Enter",
      nextArea: "F6",
      open: "Ctrl+Alt+L",
    });
    expect(keyLabels("darwin").open).toBe("⌘⌥L");
  });
});

describe("localized view titles", () => {
  it("sets the title and description at start, follows changes, and stops on disposal", () => {
    const setting = { value: "ko" };
    const l10n = new L10n(sources("en", setting));
    const view = { title: "Project Map", description: "" };
    const binding = bindLocalizedTitle(l10n, view, "view.map", "view.map.description", {
      name: "shop",
    });
    expect(view).toEqual({ title: "프로젝트 맵", description: "워크스페이스 shop" });
    expect(boundViewTitle(l10n, "view.map")).toBe(view.title);
    setting.value = "en";
    l10n.refresh();
    expect(view).toEqual({ title: "Project Map", description: "Workspace shop" });
    binding.dispose();
    setting.value = "ko";
    l10n.refresh();
    expect(view).toEqual({ title: "Project Map", description: "Workspace shop" });
    expect(boundViewTitle(l10n, "view.map")).toBeUndefined();
  });

  it("keeps an independently managed description intact", () => {
    const l10n = new L10n(sources("en", { value: "ko" }));
    const view = { title: "", description: "#4" };
    bindLocalizedTitle(l10n, view, "view.map").dispose();
    expect(view).toEqual({ title: "프로젝트 맵", description: "#4" });
  });
});

describe("the context key of the sidebar welcome texts", () => {
  it("is set at the start and on each change of lemon.language, not when nothing changed", () => {
    const setting = { value: "auto" as unknown };
    const l10n = new L10n(sources("en", setting));
    const calls: [string, string][] = [];
    const binding = bindLanguageContext(l10n, (key, value) => calls.push([key, value]));
    expect(LANGUAGE_CONTEXT_KEY).toBe("lemon.uiLanguage");
    expect(calls).toEqual([["lemon.uiLanguage", "en"]]);
    setting.value = "ko";
    l10n.refresh();
    l10n.refresh();
    setting.value = "auto";
    l10n.refresh();
    expect(calls).toEqual([
      ["lemon.uiLanguage", "en"],
      ["lemon.uiLanguage", "ko"],
      ["lemon.uiLanguage", "en"],
    ]);
    binding.dispose();
    setting.value = "ko";
    l10n.refresh();
    expect(calls).toHaveLength(3);
  });

  it("is set by the running extension from lemon.language, also after a setting change without a reload", async () => {
    vi.resetModules();
    const config = { language: "ko" as string };
    const contexts: [string, unknown][] = [];
    let onConfig: (e: { affectsConfiguration(section: string): boolean }) => void = () => {};
    vi.doMock("vscode", () => ({
      env: { language: "en" },
      l10n: { bundle: undefined },
      commands: {
        executeCommand: (command: string, key: string, value: unknown) => {
          if (command === "setContext") contexts.push([key, value]);
          return Promise.resolve();
        },
      },
      workspace: {
        getConfiguration: () => ({ get: () => config.language }),
        onDidChangeConfiguration: (listener: typeof onConfig) => {
          onConfig = listener;
          return { dispose: () => undefined };
        },
      },
      Disposable: {
        from: (...items: { dispose(): unknown }[]) => ({
          dispose: () => items.forEach((item) => item.dispose()),
        }),
      },
    }));
    try {
      const { createL10n } = await import("./l10n.js");
      const { l10n, disposable } = createL10n(
        { extensionPath: "/nowhere" } as never,
        () => undefined,
      );
      // VS Code shows English, lemon.language says Korean: the sidebar follows the setting.
      expect(l10n.language).toBe("ko");
      expect(contexts).toEqual([["lemon.uiLanguage", "ko"]]);
      config.language = "en";
      onConfig({ affectsConfiguration: (section) => section === "lemon.language" });
      expect(contexts).toEqual([
        ["lemon.uiLanguage", "ko"],
        ["lemon.uiLanguage", "en"],
      ]);
      onConfig({ affectsConfiguration: () => false });
      expect(contexts).toHaveLength(2);
      disposable.dispose();
    } finally {
      vi.doUnmock("vscode");
      vi.resetModules();
    }
  });

  it("gates one welcome entry per language and view in package.json, each with a text in both nls files", () => {
    const manifest = JSON.parse(
      readFileSync(join(process.cwd(), "extension/package.json"), "utf8"),
    ) as {
      contributes: { viewsWelcome: { view: string; contents: string; when?: string }[] };
    };
    const nls = (name: string) =>
      JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Messages;
    const en = nls("package.nls.json");
    const ko = nls("package.nls.ko.json");
    const welcome = manifest.contributes.viewsWelcome;
    const views = ["lemon.sessions", "lemon.approvals", "lemon.changesView", "lemon.decisions"];
    expect(welcome.map((w) => w.view).sort()).toEqual([...views, ...views].sort());
    for (const view of views) {
      const entries = welcome.filter((w) => w.view === view);
      const byLanguage = new Map(
        entries.map((w) => [w.when === "lemon.uiLanguage == ko" ? "ko" : "en", w]),
      );
      expect(entries.map((w) => w.when).sort(), view).toEqual([
        "lemon.uiLanguage != ko",
        "lemon.uiLanguage == ko",
      ]);
      for (const language of LANGUAGES_UNDER_TEST) {
        const key = /^%(.+)%$/.exec(byLanguage.get(language)?.contents ?? "")?.[1] ?? "";
        expect(key, view + " " + language).toMatch(
          new RegExp("^welcome\\.\\w+\\." + language + "$"),
        );
        // The text is in both nls files, whatever language VS Code shows.
        expect(en[key], key).toBeTruthy();
        expect(ko[key], key).toBe(en[key]);
        expect(/[\uac00-\ud7a3]/.test(en[key] ?? ""), key).toBe(language === "ko");
      }
    }
  });
});

const LANGUAGES_UNDER_TEST = ["en", "ko"] as const;

describe("Korean particles in the message format", () => {
  it("follows the last sound of the argument, in the extension's t() and for host sentences", () => {
    const text = (template: string, args: Record<string, string | number>) =>
      format(template, args, "ko");
    expect(text("{by|이/가} 바꿈", { by: "사용자" })).toBe("사용자가 바꿈");
    expect(text("{by|이/가} 바꿈", { by: "#14" })).toBe("#14가 바꿈");
    expect(text("{by|이/가} 바꿈", { by: "Claude Code" })).toBe("Claude Code가 바꿈");
    expect(text("{path|을/를} 읽음", { path: "src/a.ts" })).toBe("src/a.ts를 읽음");
    expect(text("{name|은/는}", { name: "파일" })).toBe("파일은");
    expect(text("{x|와/과} 연결", { x: "사용자" })).toBe("사용자와 연결");
    expect(text("{x|와/과} 연결", { x: "파일" })).toBe("파일과 연결");
    expect(text("{x|으로/로} 이동", { x: "서울" })).toBe("서울로 이동");
    expect(text("{x|으로/로} 이동", { x: "세션" })).toBe("세션으로 이동");
    expect(text("{x|이/가} 없음", { x: "" })).toBe("가 없음");
    // A number is written as {n} writes it, then the particle follows its last digit.
    expect(text("{n|이/가}", { n: 3 })).toBe("3이");
    expect(text("{n|이/가}", { n: 12 })).toBe("12가");
    // Without the argument the placeholder stays; a placeholder without | works as before.
    expect(text("{missing|이/가}", {})).toBe("{missing|이/가}");
    expect(text("{n}개", { n: 1200 })).toBe("1,200개");
    const refusal: Messages = { "x.sentence": "{path|은/는} {by|이/가} 바꿨습니다" };
    expect(translate(refusal, {}, "x.sentence", { path: "src/a.ts", by: "Codex" }, "ko")).toBe(
      "src/a.ts는 Codex가 바꿨습니다",
    );
  });

  it("is the same implementation as the webview's: the check names the pairs of ./shared/particle", async () => {
    const script = pathToFileURL(join(process.cwd(), "scripts/check-l10n.mjs")).href;
    const { PARTICLE_PAIRS: checked } = (await import(script)) as { PARTICLE_PAIRS: string[] };
    expect([...checked].sort()).toEqual(Object.keys(PARTICLE_PAIRS).sort());
  });
});

describe("the message format", () => {
  it("picks plural forms with Intl.PluralRules of the language", () => {
    const en = {
      "files#=0": "No files",
      "files#one": "{count} file",
      "files#other": "{count} files",
    };
    expect(translate(en, {}, "files", { count: 0 }, "en")).toBe("No files");
    expect(translate(en, {}, "files", { count: 1 }, "en")).toBe("1 file");
    expect(translate(en, {}, "files", { count: 12_400 }, "en")).toBe("12,400 files");
    const ko = { "files#other": "파일 {count}개" };
    expect(translate(ko, en, "files", { count: 1 }, "ko")).toBe("파일 1개");
    expect(messageKey(ko, "files", undefined, "ko")).toBe("files#other");
  });

  it("writes numbers, percentages, dates and raw values for the language", () => {
    const at = Date.UTC(2030, 0, 15, 10, 45);
    expect(format("{n}", { n: 10412 }, "en")).toBe("10,412");
    expect(format("{n}", { n: 10412 }, "ko")).toBe("10,412");
    expect(format("{n, raw}", { n: 10412 }, "en")).toBe("10412");
    expect(format("{p, percent}", { p: 0.58 }, "ko")).toBe("58%");
    expect(format("{at, date}", { at }, "en")).toBe(
      new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(at),
    );
    expect(format("{at, date}", { at }, "ko")).toBe(
      new Intl.DateTimeFormat("ko", { dateStyle: "medium" }).format(at),
    );
    expect(format("{missing} stays", {}, "en")).toBe("{missing} stays");
  });
});

describe("the shipped language files", () => {
  const root = process.cwd();
  const areas = (dir: string) => {
    const out: Record<Language, Record<string, string>> = { en: {}, ko: {} };
    for (const name of readdirSync(join(root, dir))) {
      const m = /^([a-z][a-zA-Z0-9-]*)\.(en|ko)\.json$/.exec(name);
      if (m)
        Object.assign(
          out[m[2] as Language],
          JSON.parse(readFileSync(join(root, dir, name), "utf8")),
        );
    }
    return out;
  };

  it("name every key in English and Korean", () => {
    for (const dir of ["extension/l10n/src", "extension/webview/l10n"]) {
      const { en, ko } = areas(dir);
      const base = (o: Record<string, string>) =>
        [...new Set(Object.keys(o).map((k) => k.split("#")[0]))].sort();
      expect(base(ko), dir).toEqual(base(en));
    }
  });

  it("never call the reader `I` or `the user` in Korean", () => {
    const folders = ["extension/l10n/src", "extension/webview/l10n"].map((folder) =>
      join(process.cwd(), folder),
    );
    const files = folders
      .flatMap((folder) => readdirSync(folder).map((name) => join(folder, name)))
      .filter((file) => file.endsWith(".ko.json"))
      .concat(join(process.cwd(), "extension/package.nls.ko.json"));
    const word = /(?<=^|[\s("“])(?:내가|내|나[는를의]?|사용자[가는를의]?)(?=[\s,.)]|$)/;
    const wrong = files.flatMap((file) =>
      Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>)
        .filter(([, text]) => word.test(text))
        .map(([key, text]) => `${key}: ${text}`),
    );
    expect(files.length).toBeGreaterThan(12);
    expect(wrong).toEqual([]);
  });

  it("translate every package.json title into Korean", () => {
    const en = JSON.parse(
      readFileSync(join(root, "extension/package.nls.json"), "utf8"),
    ) as Messages;
    const ko = JSON.parse(
      readFileSync(join(root, "extension/package.nls.ko.json"), "utf8"),
    ) as Messages;
    for (const [language, nls] of [
      ["en", en],
      ["ko", ko],
    ] as const) {
      const views = JSON.parse(
        readFileSync(join(root, `extension/l10n/src/views.${language}.json`), "utf8"),
      ) as Messages;
      for (const [key, value] of Object.entries(nls)) {
        if (key.startsWith("view.")) expect(views[key], key).toBe(value);
      }
    }
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
    expect(ko["command.openSessionWindow"]).toBe("세션 창 열기");
    const hangul = /[\uac00-\ud7a3]/;
    const untranslated = Object.keys(en).filter(
      (k) => en[k] === ko[k] && /[a-z]{3}/.test(en[k] ?? "") && !hangul.test(ko[k] ?? ""),
    );
    // Product and language names stay as they are, and each language's welcome text is in both
    // files on purpose: `lemon.language` picks it, whatever language VS Code shows.
    expect(untranslated.sort()).toEqual([
      "config.language.en",
      "config.language.label.en",
      "welcome.approvals.en",
      "welcome.changes.en",
      "welcome.decisions.en",
      "welcome.sessions.en",
    ]);
  });
});

describe("section 6.13: an argument that is a coded sentence itself", () => {
  const shipped = (language: Language) =>
    JSON.parse(
      readFileSync(
        join(process.cwd(), "extension/webview/l10n", `session.${language}.json`),
        "utf8",
      ),
    ) as Messages;
  const ran: Coded = {
    code: "summary.command.ran",
    args: { command: "echo done", count: 0 },
    text: "Ran echo done",
  };
  const noted = (count: number): Coded => ({
    code: "summary.command.assumptions",
    args: { count },
    text: `${count} assumptions`,
  });
  const whole = (part: Coded | string): Coded => ({
    code: "summary.command.ranNoted",
    args: { body: ran, noted: part, count: 1 },
    text: "Ran echo done · noted page size (passed)",
  });

  it("is said in the same language as the sentence around it", () => {
    expect(translateCoded(shipped("en"), whole("page size"), "en")).toBe(
      "Ran echo done · noted page size (passed)",
    );
    const korean = translateCoded(shipped("ko"), whole("page size"), "ko");
    expect(korean).toMatch(/^echo done.* · page size 기록 \(통과\)$/);
    expect(korean).not.toContain("Ran");
    expect(translateCoded(shipped("ko"), whole(noted(2)), "ko")).toContain("가정 2개 기록");
  });

  it("keeps its English text where the catalog has no entry, and in a plain template", () => {
    const odd: Coded = { code: "no.such.code", args: {}, text: "something new" };
    expect(translateCoded(shipped("ko"), whole(odd), "ko")).toContain("something new 기록");
    expect(format("a {x} b", { x: ran }, "ko")).toBe("a Ran echo done b");
    expect(
      translate({}, shipped("en"), "summary.command.ranNoted", whole(noted(2)).args, "ko"),
    ).toBe("Ran echo done · noted 2 assumptions (passed)");
  });
});
