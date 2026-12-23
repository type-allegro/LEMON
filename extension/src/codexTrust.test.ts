// The Codex trust notice (docs/extension.md section 19.4): DF9.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COPY_COMMAND, CodexTrust, doneCommand, type Store } from "./codexTrust";
import type { Localizer } from "./format";
import { type Language, translate, translateCoded } from "./shared/l10n";

const read = (language: Language) =>
  JSON.parse(
    readFileSync(
      join(process.cwd(), "extension", "l10n", "src", `editor.${language}.json`),
      "utf8",
    ),
  ) as Record<string, string>;
const localizer = (language: Language): Localizer => {
  const messages = read(language);
  return {
    t: (key, args) => translate(messages, read("en"), key, args, language),
    coded: (coded) => translateCoded(messages, coded, language),
  };
};
const EN = localizer("en");
const KO = localizer("ko");

const memory = (): Store & { values: Map<string, unknown> } => {
  const values = new Map<string, unknown>();
  return {
    values,
    get: <T>(key: string, fallback: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: (key, value) => {
      values.set(key, value);
    },
  };
};

const BANNER =
  "Codex runs LEMON's hooks only after you trust them. Start a new Codex session, type /hooks and trust the LEMON hooks.";

describe("Codex trust notice (DF9)", () => {
  it("shows nothing while Codex is not connected", () => {
    const trust = new CodexTrust(memory(), EN);
    expect(trust.banner()).toBeNull();
    expect(trust.connectStatus()).toBeNull();
    trust.connected(null);
    expect(trust.shown).toBe(false);
  });

  it("shows the banner after Connect Codex and hides it when the first hook arrives", () => {
    const trust = new CodexTrust(memory(), EN);
    let changes = 0;
    trust.onDidChange(() => (changes += 1));
    trust.connected(1000);
    expect(trust.shown).toBe(true);
    const banner = trust.banner();
    expect(banner?.text.text).toBe(BANNER);
    expect(banner?.text.code).toBe("codexTrust.banner");
    expect(banner?.actions.map((a) => [a.label.text, a.command])).toEqual([
      ["Copy /hooks", "lemon.copyHooksCommand"],
      ["Done", "lemon.codexTrustDone"],
    ]);
    expect(trust.connectStatus()).toBe("Needs attention: trust the hooks in Codex (/hooks)");

    // No hook yet, or one from before this Connect, does not end the wait.
    trust.heard(null);
    trust.heard(500);
    expect(trust.shown).toBe(true);
    // The first hook after Connect does.
    trust.heard(3000);
    expect(trust.shown).toBe(false);
    expect(trust.banner()).toBeNull();
    expect(trust.connectStatus()).toBeNull();
    expect(changes).toBe(2);
  });

  it("hides the banner on Done, and shows it again when Connect Codex runs again", () => {
    const store = memory();
    const trust = new CodexTrust(store, EN);
    trust.connected(1000);
    trust.done();
    expect(trust.banner()).toBeNull();
    // The quick pick still asks for attention: no hook arrived.
    expect(trust.connectStatus()).not.toBeNull();
    // The state survives a restart of VS Code.
    const again = new CodexTrust(store, EN);
    again.connected(1000);
    expect(again.banner()).toBeNull();
    // Connect Codex again (a newer hooks file): the banner is back.
    again.connected(5000);
    expect(again.banner()?.text.text).toBe(BANNER);
    // A hook of the earlier connection does not count for the new one.
    again.heard(3000);
    expect(again.shown).toBe(true);
    again.heard(6000);
    expect(again.shown).toBe(false);
    // Disconnect: nothing is shown.
    again.connected(null);
    expect(again.banner()).toBeNull();
  });

  it("speaks Korean when the language is Korean", () => {
    const trust = new CodexTrust(memory(), KO);
    trust.connected(1);
    expect(trust.banner()?.text.text).toBe(
      "Codex는 LEMON 훅을 신뢰한 뒤에만 실행합니다. Codex에서 새 세션을 시작한 뒤 /hooks를 입력하고 LEMON 훅을 신뢰하세요.",
    );
    expect(trust.banner()?.actions.map((a) => a.label.text)).toEqual(["/hooks 복사", "완료"]);
    expect(trust.connectStatus()).toBe("확인 필요: Codex에서 훅을 신뢰하세요 (/hooks)");
  });

  it("closing a banner runs its Done, and nothing for a banner that is not there", () => {
    const trust = new CodexTrust(memory(), EN);
    trust.connected(1000);
    const banner = trust.banner();
    if (!banner) throw new Error("no banner");
    expect(doneCommand([banner], "codexTrust")).toBe("lemon.codexTrustDone");
    expect(doneCommand([banner], "cursorReload")).toBeUndefined();
    expect(doneCommand([], "codexTrust")).toBeUndefined();
    expect(doneCommand([{ ...banner, actions: [] }], "codexTrust")).toBeUndefined();
  });

  it("gives the header of a session with hooksMissing the banner's words and its copy command", () => {
    // The notice is in that session's header, not in the window's banner row (section 19.4).
    const catalog = (language: Language) =>
      JSON.parse(
        readFileSync(
          join(process.cwd(), "extension", "webview", "l10n", `session.${language}.json`),
          "utf8",
        ),
      ) as Record<string, string>;
    expect(catalog("en")["session.hooksMissing"]).toBe(
      "LEMON's hooks have not run in this Codex session. Type /hooks in Codex and trust them.",
    );
    expect(catalog("ko")["session.hooksMissing"]).toBe(
      "이 Codex 세션에서 LEMON 훅이 실행되지 않았습니다. Codex에서 /hooks를 입력하고 훅을 신뢰하세요.",
    );
    expect(catalog("en")["session.copyHooks"]).toBe(EN.t("codexTrust.copy"));
    expect(catalog("ko")["session.copyHooks"]).toBe(KO.t("codexTrust.copy"));
    expect(COPY_COMMAND).toBe("lemon.copyHooksCommand");
  });
});
