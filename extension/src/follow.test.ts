// Following the working file (docs/extension.md section 6.8).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { editStep } from "./shared/editStep";
import {
  FOLLOW_COMMANDS,
  FOLLOW_SHOW,
  FOLLOW_TITLE_COMMANDS,
  FollowQueue,
  HIGHLIGHT_MS,
  LineHighlight,
  blameLines,
  followColumn,
  followEnabled,
  insideWorkspace,
  remoteFollowUri,
} from "./follow";
import { isLemonTab } from "./window/tabs";
import type { Step } from "./shared/session";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

/** The words of the step an edit belongs to, which the lens and the Changes rows name (section 6.9). */
const stepWords = (
  steps: readonly Step[],
  event: { id: number; episode: number | null; at: number },
): string | undefined =>
  editStep(steps, { episode: event.episode, event: event.id, at: event.at }, (s) => s.text)?.text;

/** Groups from left to right: `L` has a LEMON tab in front, `.` another tab. */
const layout = (groups: string) =>
  [...groups].map((tab, at) => ({ column: at + 1, lemon: tab === "L" }));

describe("following the working file", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of FOLLOW_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("follows by default, and the editor title action shows $(eye) Follow while following and $(eye-closed) when not", () => {
    expect(manifest.contributes.configuration.properties["lemon.follow.enabled"].default).toBe(
      true,
    );
    const menu = manifest.contributes.menus["editor/title"] as { command: string; when: string }[];
    const commands = manifest.contributes.commands as { command: string; icon: string }[];
    const shown = (id: string) => ({
      when: menu.find((m) => m.command === id)?.when,
      icon: commands.find((c) => c.command === id)?.icon,
      titles: titles(id),
    });
    // On a file of this computer and on a file of desktop, not on a version of a local diff.
    const files = "(resourceScheme == file || resource =~ /^lemon-version:.*host%3Ddesktop/)";
    expect(shown("lemon.toggleFollow.following")).toEqual({
      when: `lemon.following && ${files}`,
      icon: "$(eye)",
      titles: ["Follow", "따라가기"],
    });
    expect(shown("lemon.toggleFollow.notFollowing")).toEqual({
      when: `!lemon.following && ${files}`,
      icon: "$(eye-closed)",
      titles: ["Follow Is Off", "따라가기 꺼짐"],
    });
    expect(menu.map((m) => m.command)).toEqual([...FOLLOW_TITLE_COMMANDS]);
    // The palette keeps lemon.toggleFollow; the two title commands are hidden there.
    const palette = manifest.contributes.menus.commandPalette as {
      command: string;
      when: string;
    }[];
    for (const id of FOLLOW_TITLE_COMMANDS)
      expect(palette.find((p) => p.command === id)?.when, id).toBe("false");
  });

  it("FW1 prefers the group to the right of the window and otherwise the active group", () => {
    expect(followColumn(1, layout("L."), 1)).toBe(2);
    expect(followColumn(1, layout("L"), 1)).toBe(2);
    expect(followColumn(undefined, layout(".."), 2)).toBe(2);
  });

  it("FW9 covers no LEMON tab: the group used last, the next one on the right, or a new one", () => {
    // The window hidden and a LEMON tab in front of the active group.
    expect(followColumn(undefined, layout("L"), 1)).toBe(2);
    expect(followColumn(undefined, layout("L."), 1)).toBe(2);
    expect(followColumn(undefined, layout(".L"), 2)).toBe(3);
    expect(followColumn(undefined, layout("LL."), 1)).toBe(3);
    expect(followColumn(undefined, layout("LL"), 1)).toBe(3);
    // The window beside a LEMON tab.
    expect(followColumn(1, layout("LL"), 1)).toBe(3);
    expect(followColumn(1, layout("LL."), 3)).toBe(3);
    expect(followColumn(2, layout(".LL"), 1)).toBe(4);
    // The group Follow used last, on either side, unless it is gone or shows a LEMON tab now.
    expect(followColumn(undefined, layout(".L."), 2, 1)).toBe(1);
    expect(followColumn(undefined, layout("L.."), 1, 3)).toBe(3);
    expect(followColumn(undefined, layout("L."), 1, 3)).toBe(2);
    expect(followColumn(undefined, layout("L.L"), 1, 3)).toBe(2);
    // Where no LEMON tab is in front, nothing changes.
    expect(followColumn(undefined, layout("L.."), 2, 3)).toBe(2);
    expect(followColumn(1, layout("L.."), 1, 3)).toBe(2);
  });

  it("FW9 knows each of LEMON's tabs by its view type", () => {
    const sources = [
      ["window/index.ts", "VIEW_TYPE"],
      ["mapPanel.ts", "MAP_PANEL_VIEW_TYPE"],
      ["changes/changesPanel.ts", "CHANGES_VIEW_TYPE"],
      ["changes/impactPanel.ts", "IMPACT_VIEW_TYPE"],
      ["revert.ts", "REVERT_VIEW_TYPE"],
      ["runs.ts", "RUN_VIEW_TYPE"],
    ] as const;
    const tab = (input: unknown) => ({ input }) as Parameters<typeof isLemonTab>[0];
    for (const [file, name] of sources) {
      const text = readFileSync(join(process.cwd(), "extension/src", file), "utf8");
      const viewType = new RegExp(`const ${name} = "([^"]+)"`).exec(text)?.[1];
      expect(viewType, file).toBeDefined();
      expect(isLemonTab(tab({ viewType: `mainThreadWebview-${viewType}` })), file).toBe(true);
    }
    for (const input of [
      undefined,
      { uri: "file:///lemon.ts" },
      { viewType: "mainThreadWebview-markdown.preview" },
      { viewType: "mainThreadWebview-other-lemonade.view" },
    ])
      expect(isLemonTab(tab(input))).toBe(false);
    expect(isLemonTab(undefined)).toBe(false);
  });

  it("FW2 waits three seconds after the last action and catches up to the newest file", async () => {
    vi.useFakeTimers();
    try {
      const open = vi.fn(async (_path: string) => undefined);
      const follow = new FollowQueue(() => false, open);
      follow.action();
      follow.add("first.ts");
      await vi.advanceTimersByTimeAsync(1000);
      follow.add("second.ts");
      follow.action();
      await vi.advanceTimersByTimeAsync(2999);
      expect(open).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(open.mock.calls).toEqual([["second.ts"]]);
      follow.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it("FW3 waits while the target is dirty or pinned", async () => {
    vi.useFakeTimers();
    try {
      let pinned = true;
      const open = vi.fn(async (_path: string) => undefined);
      const follow = new FollowQueue(() => pinned, open);
      follow.add("first.ts");
      await vi.advanceTimersByTimeAsync(1200);
      expect(open).not.toHaveBeenCalled();
      pinned = false;
      await vi.advanceTimersByTimeAsync(700);
      expect(open.mock.calls).toEqual([["first.ts"]]);
      follow.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it("FW4 coalesces a burst into one open and observes the 700 ms spacing", async () => {
    vi.useFakeTimers();
    try {
      const open = vi.fn(async (_path: string) => undefined);
      const follow = new FollowQueue(() => false, open);
      for (let n = 0; n < 10; n++) {
        follow.add(`file-${n}.ts`);
        await vi.advanceTimersByTimeAsync(30);
      }
      await vi.advanceTimersByTimeAsync(20);
      expect(open.mock.calls).toEqual([["file-9.ts"]]);
      follow.add("later.ts");
      await vi.advanceTimersByTimeAsync(699);
      expect(open).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(open.mock.calls).toEqual([["file-9.ts"], ["later.ts"]]);
      follow.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it("FW1 opens beside the window without taking focus, and only inside this window", () => {
    expect(FOLLOW_SHOW).toEqual({ preview: true, preserveFocus: true });
    expect(insideWorkspace("/work/src/retry.ts", ["/work"])).toBe(true);
    expect(insideWorkspace("/other/retry.ts", ["/work"])).toBe(false);
  });

  it("FW5 highlights exactly the changed lines for 10 seconds and speaks the CodeLens", () => {
    vi.useFakeTimers();
    try {
      const lines = blameLines(
        [
          { event: 3, start: 4, end: 5 },
          { event: 9, start: 1, end: 1 },
        ],
        3,
        20,
      );
      expect(lines).toEqual([{ start: 3, end: 4 }]);
      let cleared = false;
      const mark = new LineHighlight();
      mark.show(lines, () => {
        cleared = true;
      });
      expect(mark.lines).toEqual(lines);
      vi.advanceTimersByTime(HIGHLIGHT_MS - 1);
      expect(mark.lines).toEqual(lines);
      vi.advanceTimersByTime(1);
      expect(mark.lines).toEqual([]);
      expect(cleared).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("FW5 names the work step of the edit, never the Not verified inference that lists it", () => {
    const step = (
      id: number,
      at: number,
      kind: Step["kind"],
      text: string,
      source: string,
    ): Step => ({
      id,
      session: 1,
      episode: 14,
      at,
      kind,
      text,
      textCode: null,
      provenance: source.startsWith("rule:") ? "inference" : "claim",
      source,
      kindBy: "agent",
      status: null,
      items: [],
      events: [77],
      supersedes: null,
      seq: id,
    });
    const edit = { id: 77, episode: 14, at: 2_000 };
    const work = step(1, 1_000, "progress", "check the limit on add", "mcp:report_step");
    const unverified = step(
      2,
      3_000,
      "next",
      "Not verified: no check ran after the last edit",
      "rule:unverified",
    );
    expect(stepWords([work, unverified], edit)).toBe("check the limit on add");
    expect(stepWords([unverified], edit)).toBeUndefined();
  });

  it("FW5 names the plan item the edit was made under, also after an update or a newer plan", () => {
    const item = (text: string, status: Step["items"][number]["status"]) => ({
      text,
      status,
      source: "todo",
    });
    const step = (id: number, at: number, change: Partial<Step>): Step => ({
      id,
      session: 1,
      episode: 14,
      at,
      kind: "progress",
      text: "",
      textCode: null,
      provenance: "claim",
      source: "todo",
      kindBy: "agent",
      status: null,
      items: [],
      events: [],
      supersedes: null,
      seq: id,
      ...change,
    });
    const older = step(1, 1_000, {
      kind: "plan",
      items: [
        item("Read the importer", "completed"),
        item("check the limit on add", "in_progress"),
        item("test the limit", "pending"),
      ],
    });
    const done = step(2, 3_000, { items: [item("check the limit on add", "completed")] });
    const started = step(3, 3_000, { items: [item("test the limit", "in_progress")] });
    const newer = step(4, 5_000, {
      kind: "plan",
      items: [item("Write the release note", "in_progress")],
      supersedes: 1,
    });
    const steps = [older, done, started, newer];
    expect(stepWords(steps, { id: 77, episode: 14, at: 2_000 })).toBe("check the limit on add");
    expect(stepWords(steps, { id: 78, episode: 14, at: 4_000 })).toBe("test the limit");
    expect(stepWords(steps, { id: 79, episode: 14, at: 6_000 })).toBe("Write the release note");
    // The session's steps: an edit of a later episode is under that plan once that episode went on
    // with it, else it has its own step.
    const later = step(5, 7_000, { episode: 15, text: "Looked at the tests", events: [80] });
    const again = step(6, 7_100, { episode: 15, items: [item("test the limit", "in_progress")] });
    const edit = { id: 80, episode: 15, at: 7_500 };
    expect(stepWords([older, done, started, later], edit)).toBe("Looked at the tests");
    expect(stepWords([older, done, started, later, again], edit)).toBe("test the limit");
  });

  it("FW6 follows a driven session unless the setting or that session says otherwise", () => {
    expect(followEnabled(true, undefined, "driven")).toBe(true);
    expect(followEnabled(true, undefined, "observed")).toBe(false);
    expect(followEnabled(true, false, "driven")).toBe(false);
    expect(followEnabled(false, undefined, "driven")).toBe(false);
  });

  it("FW8 names a desktop edit's lemon-version document by its host, workspace, tree and version", () => {
    const uri = remoteFollowUri("expense-cli", 41, "src/commands/add.ts", "wt/a");
    expect(uri.scheme).toBe("lemon-version");
    expect(uri.path).toBe("/src/commands/add.ts");
    expect(uri.query).toContain("ws=expense-cli");
    expect(uri.query).toContain("v=41");
    expect(uri.query).toContain("side=after");
    expect(uri.query).toContain("host=desktop");
    expect(uri.query).toContain("tree=wt%2Fa");
  });
});
