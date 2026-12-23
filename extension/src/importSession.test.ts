// Importing a past session (docs/extension.md section 11.5): the command's steps against a stand-in
// for VS Code and the host, and what the manifest contributes for it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  IMPORT_COMMANDS,
  runImport,
  sessionItem,
  toolItem,
  IMPORT_TOOLS,
  type ImportEnv,
  type ListedSession,
} from "./importSession";
import { translate, type Language, type MessageArgs } from "./shared/l10n";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");
const catalog = {
  en: { ...read("l10n/src/import.en.json"), ...read("l10n/src/editor.en.json") },
  ko: { ...read("l10n/src/import.ko.json"), ...read("l10n/src/editor.ko.json") },
};

function lemon(language: Language = "en") {
  return {
    l10n: {
      language,
      t: (key: string, args?: MessageArgs) => translate(catalog[language], {}, key, args, language),
    },
  } as never;
}

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

const past = (extra: Partial<ListedSession> = {}): ListedSession => ({
  tool: "claude-code",
  path: "/home/u/.claude/projects/-work-units/s1.jsonl",
  session: "s1",
  started: 1_797_501_600_000,
  updated: 1_797_505_000_000,
  title: "Fix the units test",
  prompts: 2,
  imported: false,
  size: 12_700,
  ...extra,
});

function env(overrides: Partial<ImportEnv> = {}): ImportEnv & { messages: string[] } {
  const messages: string[] = [];
  return {
    messages,
    workspaces: () => [{ id: "w1", name: "units" }],
    pickWorkspace: async (items) => items[0]?.id,
    pickTool: async () => "claude-code",
    pickSession: async (sessions) => sessions.at(0),
    list: async () => ({ sessions: [past()] }),
    import: async () => ({ session: 7, episodes: 2, events: 30, edits: 3 }),
    info: (m) => void messages.push(`info: ${m}`),
    error: (m) => void messages.push(`error: ${m}`),
    open: vi.fn(),
    ...overrides,
  };
}

describe("importSession", () => {
  it("contributes the command with an English and a Korean title", () => {
    for (const id of IMPORT_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("picks tool and session, imports the chosen file and opens the window on the session", async () => {
    const e = env();
    const spy = vi.spyOn(e, "import");
    const result = await runImport(lemon(), e);
    expect(result?.session).toBe(7);
    expect(spy).toHaveBeenCalledWith("w1", past().path);
    expect(e.open).toHaveBeenCalledWith("w1", 7);
    expect(e.messages).toEqual(["info: Imported “Fix the units test”: 2 episodes, edits: 3."]);
  });

  it("asks which workspace only when there are several", async () => {
    const asked = vi.fn(async (items: { id: string }[]) => items.at(1)?.id);
    const e = env({
      workspaces: () => [
        { id: "w1", name: "a" },
        { id: "w2", name: "b" },
      ],
      pickWorkspace: asked,
    });
    const spy = vi.spyOn(e, "list");
    await runImport(lemon(), e);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("w2", "claude-code");
  });

  it("says so when there is no workspace or no past session, and imports nothing", async () => {
    const none = env({ workspaces: () => [] });
    expect(await runImport(lemon(), none)).toBeUndefined();
    expect(none.messages).toEqual([
      "info: Open a folder that LEMON watches before importing a past session.",
    ]);
    const empty = env({ list: async () => ({ sessions: [] }), pickTool: async () => "codex" });
    const spy = vi.spyOn(empty, "import");
    expect(await runImport(lemon(), empty)).toBeUndefined();
    expect(empty.messages).toEqual(["info: No past Codex sessions of this workspace were found."]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("stops quietly when the person closes a pick", async () => {
    for (const closed of [
      env({ pickTool: async () => undefined }),
      env({ pickSession: async () => undefined }),
    ]) {
      const spy = vi.spyOn(closed, "import");
      expect(await runImport(lemon(), closed)).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
      expect(closed.messages).toEqual([]);
    }
  });

  it("reports a failure of the host, in Korean for a Korean window", async () => {
    const e = env({
      import: async () => {
        throw new Error("The transcript could not be read.");
      },
    });
    expect(await runImport(lemon(), e)).toBeUndefined();
    expect(e.messages).toEqual([
      "error: Could not import the session: The transcript could not be read.",
    ]);
    expect(e.open).not.toHaveBeenCalled();
    const k = env({ list: async () => ({ sessions: [] }) });
    await runImport(lemon("ko"), k);
    expect(k.messages[0]).toMatch(/^info: .*Claude Code.*[\uac00-\ud7a3]/);
  });

  it("lists the first prompt or title, project, relative age, prompt count and full path in the copy tooltip", () => {
    const item = sessionItem(lemon(), past({ imported: true }), "units", past().updated + 120_000);
    expect(item.label).toBe("Fix the units test");
    expect(item.detail).toContain("units · 2 min ago");
    expect(item.detail).toContain("2 prompts");
    expect(item.detail).toContain("already imported");
    expect(item.detail).not.toContain(past().path);
    // The first button opens the transcript (a file icon), the second copies its path (N4-P2-40).
    expect(item.buttons?.map((b) => (b.iconPath as { id: string }).id)).toEqual([
      "go-to-file",
      "copy",
    ]);
    expect(item.buttons?.[0]?.tooltip).toBe(`Open transcript file\n${past().path}`);
    expect(item.buttons?.[1]?.tooltip).toBe(`Copy transcript path\n${past().path}`);
    expect(
      sessionItem(lemon(), past({ title: "", prompts: 1, imported: false }), "units").label,
    ).toBe("s1");
    expect(sessionItem(lemon(), past({ prompts: 1 }), "units").detail).toContain("1 prompt");
  });

  it("leaves the prompt count out for a transcript that was not read whole, in English and Korean", () => {
    const long = past({ prompts: null, imported: true });
    const now = past().updated + 120_000;
    expect(sessionItem(lemon(), long, "units", now).detail).toBe(
      "units · 2 min ago · already imported",
    );
    const korean = sessionItem(lemon("ko"), long, "units", now).detail ?? "";
    expect(korean).not.toMatch(/프롬프트|null|\{/);
    expect(korean).toContain("이미 가져옴");
  });

  it("says how many transcripts could not be read, with the ones that could", async () => {
    const list = async () => ({ sessions: [past()], unread: 2 });
    const e = env({ list, pickTool: async () => "codex" });
    await runImport(lemon(), e);
    expect(e.messages[0]).toBe(
      "info: 2 Codex transcripts could not be read, so LEMON does not know which folder they belong to.",
    );
    expect(e.messages).toHaveLength(2);
    const k = env({ list });
    await runImport(lemon("ko"), k);
    expect(k.messages[0]).toContain("2개를 읽지 못해");
  });
});

describe("the agent quick pick (N5-P2-18)", () => {
  it("gives each agent the badge it has in every other list: its letter in its color", () => {
    const svg = (item: ReturnType<typeof toolItem>) =>
      decodeURIComponent(
        String((item.iconPath as { dark: { toString(): string } }).dark.toString()).replace(
          /^data:image\/svg\+xml;utf8,/,
          "",
        ),
      );
    const items = IMPORT_TOOLS.map((tool) => toolItem(lemon(), tool));
    expect(items.map((item) => item.label)).toEqual(["Claude Code", "Codex", "Cursor"]);
    expect(items.map((item) => /<text[^>]*>(.)<\/text>/.exec(svg(item))?.[1])).toEqual([
      "C",
      "X",
      "U",
    ]);
    for (const item of items) {
      expect(item.iconPath).toHaveProperty("light");
      // The agent alone: no state badge, and not drawn faded like an ended session.
      expect(svg(item)).not.toMatch(/<circle|opacity/);
    }
  });

  it("fills the badge, so that its letter reads on the row's own color, the selected blue too (N6-P2-4)", () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const c = parseInt(hex.slice(at, at + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
      return (high + 0.05) / (low + 0.05);
    };
    for (const tool of IMPORT_TOOLS)
      for (const theme of ["light", "dark"] as const) {
        const icon = toolItem(lemon(), tool).iconPath as Record<string, { toString(): string }>;
        const text = decodeURIComponent(icon[theme]!.toString());
        const box = /<rect[^>]* fill="(#[0-9A-Fa-f]{6})"[^>]* stroke="(#[0-9A-Fa-f]{6})"/.exec(
          text,
        );
        const letter = /<text[^>]* fill="(#[0-9A-Fa-f]{6})"/.exec(text)?.[1];
        expect(box, `${tool}, ${theme}: a filled box`).not.toBeNull();
        // The letter stands on the badge, not on the row, whatever the row's color is.
        expect(contrast(letter!, box![1]!), `${tool}, ${theme}`).toBeGreaterThanOrEqual(4.5);
        // The box keeps an edge on the blue of a selected row of VS Code's own themes.
        const blue = theme === "light" ? "#005FB8" : "#0078D4";
        expect(contrast(box![2]!, blue), `${tool}, ${theme}: the edge`).toBeGreaterThanOrEqual(3);
      }
  });
});
