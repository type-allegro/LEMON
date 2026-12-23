// The CodeLens above a followed edit follows lemon.language without a reload (section 6.13).
import { expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  lens: undefined as undefined | { onDidChangeCodeLenses: (listener: () => void) => unknown },
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  return {
    ...actual,
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2 },
    commands: { registerCommand: () => none, executeCommand: async () => undefined },
    languages: {
      registerCodeLensProvider: (_selector: unknown, provider: typeof hooks.lens) => {
        hooks.lens = provider;
        return none;
      },
    },
    window: {
      ...actual.window,
      visibleTextEditors: [],
      onDidChangeTextEditorSelection: () => none,
    },
    workspace: {
      onDidChangeTextDocument: () => none,
      getConfiguration: () => ({ get: () => true }),
    },
  };
});

import { L10n } from "./l10n";
import { registerFollow } from "./follow";
import type { Lemon } from "./extension";

it("asks VS Code for the lenses again when the language changes", () => {
  let setting = "en";
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle: () => ({}),
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const none = { dispose() {} };
  const lemon = { l10n, service: { onDidChange: () => none } } as unknown as Lemon;
  const window = { onDidChange: () => none } as never;
  const subscriptions = registerFollow(lemon, window, {} as never);
  let asked = 0;
  hooks.lens?.onDidChangeCodeLenses(() => (asked += 1));
  setting = "ko";
  l10n.refresh();
  expect(asked).toBe(1);
  for (const s of subscriptions) s.dispose();
  setting = "en";
  l10n.refresh();
  expect(asked).toBe(1);
});
