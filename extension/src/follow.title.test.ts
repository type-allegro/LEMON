// The editor title action of section 6.8: both of its icon states run what lemon.toggleFollow runs.
import { expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  commands: new Map<string, () => Promise<void> | void>(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  return {
    ...actual,
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2 },
    commands: {
      registerCommand: (id: string, handler: () => Promise<void> | void) => {
        hooks.commands.set(id, handler);
        return none;
      },
      executeCommand: async () => undefined,
    },
    languages: { registerCodeLensProvider: () => none },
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
import { FOLLOW_TITLE_COMMANDS, registerFollow } from "./follow";
import type { Lemon } from "./extension";

it("turns follow off from $(eye) and on from $(eye-closed), as lemon.toggleFollow does", async () => {
  const none = { dispose() {} };
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => "en",
    bundle: () => ({}),
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const lemon = { l10n, service: { onDidChange: () => none } } as unknown as Lemon;
  const session = { id: 4, host: "local" };
  let following = true;
  const setFollow = vi.fn(async (_session: unknown, enabled: boolean) => {
    following = enabled;
  });
  const open = vi.fn();
  const window = {
    onDidChange: () => none,
    state: { selected: { session } as { session: typeof session } | null },
    following: () => following,
    setFollow,
    open,
  };
  const subscriptions = registerFollow(lemon, window as never, {} as never);
  const [shownWhileFollowing, shownWhenNot] = FOLLOW_TITLE_COMMANDS;
  await hooks.commands.get(shownWhileFollowing)?.();
  expect(setFollow).toHaveBeenLastCalledWith(session, false);
  await hooks.commands.get(shownWhenNot)?.();
  expect(setFollow).toHaveBeenLastCalledWith(session, true);
  await hooks.commands.get("lemon.toggleFollow")?.();
  expect(setFollow).toHaveBeenLastCalledWith(session, false);
  expect(setFollow).toHaveBeenCalledTimes(3);
  // With no session selected, each opens the session window.
  window.state.selected = null;
  for (const id of [...FOLLOW_TITLE_COMMANDS, "lemon.toggleFollow"])
    await hooks.commands.get(id)?.();
  expect(open).toHaveBeenCalledTimes(3);
  for (const s of subscriptions) s.dispose();
});
