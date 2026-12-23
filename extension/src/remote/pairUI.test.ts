import { describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import { L10n } from "../l10n";
import en from "../../l10n/src/remote.en.json";
import ko from "../../l10n/src/remote.ko.json";

const ui = vi.hoisted(() => ({
  input: undefined as vscode.InputBox | undefined,
  accept: () => {},
  copy: () => {},
  hide: () => {},
  clipboard: vi.fn(async (_text: string) => {}),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    env: { clipboard: { writeText: ui.clipboard } },
    window: {
      ...actual.window,
      createInputBox: () => {
        const box = {
          show() {},
          hide() {
            ui.hide();
          },
          dispose() {},
          onDidTriggerButton(listener: () => void) {
            ui.copy = listener;
          },
          onDidAccept(listener: () => void) {
            ui.accept = listener;
          },
          onDidChangeValue() {},
          onDidHide(listener: () => void) {
            ui.hide = listener;
          },
        };
        ui.input = box as unknown as vscode.InputBox;
        return box;
      },
    },
  };
});

import { showDesktopPairingCode } from "./index";

describe("desktop pairing code", () => {
  it.each(["en", "ko"] as const)("offers the complete code to copy in %s", async (language) => {
    const l10n = new L10n({
      setting: () => language,
      displayLanguage: () => language,
      bundle: () => (language === "en" ? en : ko),
      catalog: () => ({}),
      loaded: () => undefined,
    });
    const code = `lemonh1-${"a".repeat(100)}`;
    ui.clipboard.mockClear();
    const done = showDesktopPairingCode(l10n, code, "ABCD-1234");
    // The window on the desktop names the other computer, not the desktop it is on (N4-P2-36).
    expect(ui.input?.title).toBe(
      language === "en"
        ? "Pair this desktop with another computer"
        : "이 데스크톱을 다른 컴퓨터와 페어링",
    );
    // What to do and the other computer's fingerprint, in one prompt whose Korean words VS Code
    // cannot break in the middle (K4-2: a word joiner between the syllables). Enter copies the code,
    // which the button's icon and VS Code's own line say: the prompt does not (N5-P2-21).
    const prompt = (ui.input?.prompt ?? "").replaceAll("\u2060", "");
    expect(prompt).toBe(
      language === "en"
        ? "Paste this code on the other computer. That computer's fingerprint: ABCD-1234."
        : "다른 컴퓨터에 이 코드를 붙여 넣으세요. 그 컴퓨터 지문: ABCD-1234.",
    );
    expect(prompt).not.toMatch(/Enter/);
    expect(prompt).not.toMatch(/laptop|노트북|Pair with desktop|데스크톱과 페어링/);
    expect(ui.input?.prompt?.includes("\u2060")).toBe(language === "ko");
    expect(ui.input?.value).toBe(code);
    expect(ui.input?.valueSelection).toEqual([0, 0]);
    expect(ui.input?.buttons[0]?.tooltip).toBe(language === "en" ? "Copy Code" : "코드 복사");
    if (language === "en") ui.accept();
    else ui.copy();
    await done;
    expect(ui.clipboard).toHaveBeenCalledExactlyOnceWith(code);
  });
});
