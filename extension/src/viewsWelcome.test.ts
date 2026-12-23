// Section 6.10: every list and tab has a sentence and one action when empty. A LEMON tree view in
// the sidebar shows its viewsWelcome content while it has no rows, so each one needs it, in English
// and Korean, with one command link to a command the extension contributes. The Project Map view
// (`lemon.map`) is a webview: its empty state is drawn by MapViewPage.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const nls: Record<string, string> = read("package.nls.json") as Record<string, string>;
const nlsKo: Record<string, string> = read("package.nls.ko.json") as Record<string, string>;

type View = { id: string; type?: string };
type Welcome = { view: string; contents: string; when?: string };

const views: View[] = Object.values(manifest.contributes.views as Record<string, View[]>).flat();
const treeViews = views.filter((view) => view.id.startsWith("lemon.") && view.type !== "webview");
const welcomes: Welcome[] = manifest.contributes.viewsWelcome ?? [];
const commands = new Set<string>(
  (manifest.contributes.commands as { command: string }[]).map((c) => c.command),
);

function text(contents: string, table: Record<string, string>): string {
  const key = /^%(.+)%$/.exec(contents)?.[1];
  expect(key, `contents ${contents} is a %key%`).toBeTruthy();
  expect(table[key!], `package.nls entry ${key}`).toBeTruthy();
  return table[key!]!;
}

describe("viewsWelcome of the LEMON views", () => {
  it("names every language in the settings dropdown in both display languages", () => {
    const config = manifest.contributes.configuration.properties["lemon.language"];
    expect(config.enum).toEqual(["auto", "en", "ko"]);
    expect(config.enumItemLabels.map((key: string) => text(key, nls))).toEqual([
      "Auto",
      "English",
      "한국어",
    ]);
    expect(config.enumItemLabels.map((key: string) => text(key, nlsKo))).toEqual([
      "자동",
      "English",
      "한국어",
    ]);
  });
  it("the check sees the tree views", () => {
    expect(treeViews.map((v) => v.id)).toEqual(
      expect.arrayContaining([
        "lemon.sessions",
        "lemon.approvals",
        "lemon.changesView",
        "lemon.decisions",
      ]),
    );
    expect(treeViews.map((v) => v.id)).not.toContain("lemon.map");
  });

  it.each(treeViews.map((v) => v.id))(
    "%s has one sentence and one command link, in English and Korean",
    (id) => {
      const own = welcomes.filter((w) => w.view === id);
      const en = own.filter((w) => w.when?.includes("!= ko"));
      const ko = own.filter((w) => w.when?.includes("== ko"));
      expect(own, `a viewsWelcome for ${id}`).toHaveLength(2);
      expect(en).toHaveLength(1);
      expect(ko).toHaveLength(1);
      for (const [welcome, table] of [
        [en[0]!, nls],
        [ko[0]!, nlsKo],
      ] as const) {
        const content = text(welcome.contents, table);
        const links = [...content.matchAll(/\[([^\]]+)\]\(command:([\w.]+)\)/g)];
        expect(links, `${id} has exactly one command link`).toHaveLength(1);
        expect(commands.has(links[0]![2]!), `${links[0]![2]} is a contributed command`).toBe(true);
        const sentence = content.replace(/\[[^\]]+\]\(command:[\w.]+\)/g, "").trim();
        expect(sentence.length, `${id} has a sentence`).toBeGreaterThan(10);
        // A sentence and a link inside it, never a button of its own on a line (N5-P2-6): every
        // empty view reads alike.
        expect(content, `${id} has its link in the sentence`).not.toMatch(/\n\[[^\]]+\]\(command:/);
      }
      // The Korean text is Korean and is not the English one.
      expect(text(ko[0]!.contents, nlsKo)).toMatch(/[가-힣]/);
      expect(text(ko[0]!.contents, nlsKo)).not.toBe(text(en[0]!.contents, nls));
    },
  );

  it("fails for a LEMON view without viewsWelcome", () => {
    const missing = (list: View[], contents: Welcome[]) =>
      list.filter((v) => !contents.some((w) => w.view === v.id)).map((v) => v.id);
    expect(missing(treeViews, welcomes)).toEqual([]);
    expect(missing([...treeViews, { id: "lemon.new" }], welcomes)).toEqual(["lemon.new"]);
    expect(
      missing(
        treeViews,
        welcomes.filter((w) => w.view !== "lemon.decisions"),
      ),
    ).toEqual(["lemon.decisions"]);
  });
});

describe("the empty Sessions view and the sizes of the sidebar views (N5-P2-6, N5-P2-8)", () => {
  const links = (table: Record<string, string>, key: string) =>
    [...table[key]!.matchAll(/\[([^\]]+)\]\(command:([\w.]+)\)/g)].map((m) => [m[1], m[2]]);

  it("reads as a sentence and a link in sentence case, as Changes and Decisions do", () => {
    expect(links(nls, "welcome.sessions.en")).toEqual([["Start a task", "lemon.newTask"]]);
    expect(links(nlsKo, "welcome.sessions.ko")).toEqual([["작업 시작하기", "lemon.newTask"]]);
  });

  it("gives every LEMON view a share of the sidebar, so that no view stays tall and empty", () => {
    const own = views.filter((v) => v.id.startsWith("lemon."));
    const sizes = Object.fromEntries(
      own.map((v) => [v.id, (v as View & { initialSize?: number }).initialSize]),
    );
    expect(Object.keys(sizes)).toEqual([
      "lemon.map",
      "lemon.sessions",
      "lemon.approvals",
      "lemon.changesView",
      "lemon.decisions",
    ]);
    for (const [id, size] of Object.entries(sizes)) {
      expect(Number.isInteger(size) && size! > 0, `${id} has an initialSize`).toBe(true);
    }
    // The map's share is not larger than its rows need (G8-DESIGN-7 P2-3), and not smaller than its
    // first two rows need: with 5 it lost 10 px, and a row was cut (G8-MAPFIX-1, round 2).
    expect(sizes["lemon.map"]).toBe(6);
    // The map and the lists that fill first have the most; the short queue of approvals the least.
    expect(sizes["lemon.approvals"]).toBeLessThan(sizes["lemon.changesView"]!);
    expect(sizes["lemon.changesView"]).toBeLessThan(sizes["lemon.sessions"]!);
    expect(sizes["lemon.sessions"]).toBeLessThanOrEqual(sizes["lemon.map"]!);
  });
});
