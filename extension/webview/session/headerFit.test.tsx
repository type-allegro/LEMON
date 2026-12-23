// @vitest-environment jsdom
// The session header in the laptop's frames (G8-UIPOL-4, second return): the meta line leaves out
// whole parts instead of cutting each to a few letters, and the Stop menu opens as a layer that
// changes nothing of the header (session-stop-menu). Section 6.4.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../src/shared/journal";
import { windowFixture } from "./fixture";
import { LEAST_EM, META_RANK, fitMeta, stopMenuPlace, type MetaPartSize } from "./headerFit";
import { mountSession } from "./testHarness";

const webview = readFileSync(join(process.cwd(), "extension/webview/webview.css"), "utf8");

/** The declarations of the rule whose selector list is exactly `selector`; the last one by default. */
function rule(css: string, selector: RegExp, which: "first" | "last" = "last"): string {
  const pattern = new RegExp(`(?:^|\\}|\\*/)\\s*${selector.source}\\s*\\{([^}]*)\\}`, "g");
  const found = Array.from(css.matchAll(pattern));
  expect(found.length, `no rule ${selector.source}`).toBeGreaterThan(0);
  return found[which === "first" ? 0 : found.length - 1]![1]!;
}

const english = Object.assign(
  {},
  ...Object.values(
    import.meta.glob<Record<string, string>>("../l10n/*.en.json", {
      eager: true,
      import: "default",
    }),
  ),
) as Record<string, string>;

/** The live window with its selected session driven by LEMON in this folder. */
function driven(change: Partial<Session> = {}) {
  const state = windowFixture();
  state.selected!.session = { ...state.selected!.session, control: "driven", ...change };
  return state;
}

/** jsdom lays nothing out: each part of the meta line gets the width the frames measure. */
const WIDTH: Record<string, number> = {
  tool: 90,
  model: 110,
  branch: 45,
  control: 120,
  where: 150,
  folder: 230,
  host: 50,
  elapsed: 50,
};
let room = 1000;

function box(width: number) {
  return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 16, width, height: 16 };
}

beforeEach(() => {
  room = 1000;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("session-live-meta")) return box(room) as DOMRect;
    const kind = Array.from(this.classList)
      .find((name) => name.startsWith("session-meta-") && name !== "session-meta-part")
      ?.slice("session-meta-".length);
    if (this.classList.contains("session-meta-part") && kind) {
      // A dropped part is not laid out; the fit measures every part with no `data-fit` first.
      return box(this.dataset.fit === "drop" ? 0 : (WIDTH[kind] ?? 0)) as DOMRect;
    }
    return box(0) as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const meta = (container: HTMLElement) =>
  container.querySelector(".session-live-meta") as HTMLParagraphElement;
const fits = (container: HTMLElement) =>
  Object.fromEntries(
    Array.from(meta(container).querySelectorAll<HTMLElement>(":scope > .session-meta-part")).map(
      (part) => [part.className.split(" ")[1]!.slice("session-meta-".length), part.dataset.fit],
    ),
  );

describe("the meta line gives way by whole parts", () => {
  const line = (rank: (keyof typeof WIDTH)[]): MetaPartSize[] =>
    rank.map((kind) => ({ width: WIDTH[kind]!, rank: META_RANK[kind] ?? null }));
  const local = line(["tool", "model", "branch", "control", "where", "host", "elapsed"]);
  const whole = { dropped: [], cut: null, short: null };

  it("drops the least important parts whole, and cuts only where the session edits", () => {
    // 615 px of parts: how LEMON holds it goes first, then the model, then the branch.
    expect(fitMeta(local, 700, 78)).toEqual(whole);
    expect(fitMeta(local, 520, 78)).toEqual({ ...whole, dropped: [3] });
    expect(fitMeta(local, 400, 78)).toEqual({ ...whole, dropped: [3, 1] });
    expect(fitMeta(local, 345, 78)).toEqual({ ...whole, dropped: [3, 1, 2] });
    // Then `Direct in this folder` is cut while 78 px of it show...
    expect(fitMeta(local, 300, 78)).toEqual({ ...whole, dropped: [3, 1, 2], cut: 4 });
    // ...and leaves too when fewer would, so no part is ever cut to a letter or two.
    expect(fitMeta(local, 250, 78)).toEqual({ ...whole, dropped: [3, 1, 2, 4] });
    // Then the tool goes, which the mark beside the title names too, and the computer last.
    expect(fitMeta(local, 189, 78)).toEqual({ ...whole, dropped: [3, 1, 2, 4, 0] });
    expect(fitMeta(local, 99, 78)).toEqual({ ...whole, dropped: [3, 1, 2, 4, 0, 5] });
    // The time never leaves.
    expect(fitMeta(local, 10, 78).dropped).not.toContain(6);
  });

  it("cuts the folder of a desktop session before the computer, which stays after the tool", () => {
    const away = line(["tool", "model", "branch", "folder", "control", "where", "elapsed"]);
    // Of 230 px ` on desktop` has 100, and `desktop` alone 80.
    Object.assign(away[3]!, { beside: 100, short: 80 });
    expect(fitMeta(away, 520, 78)).toEqual({ ...whole, dropped: [4, 1, 2] });
    expect(fitMeta(away, 480, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5] });
    // The folder keeps 78 px beside the computer: with the tool, then without it.
    expect(fitMeta(away, 318, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5], cut: 3 });
    expect(fitMeta(away, 317, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5, 0] });
    expect(fitMeta(away, 228, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5, 0], cut: 3 });
    // Then only the computer is left of it, as long as it fits beside the time.
    expect(fitMeta(away, 227, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5, 0], short: 3 });
    expect(fitMeta(away, 130, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5, 0], short: 3 });
    expect(fitMeta(away, 129, 78)).toEqual({ ...whole, dropped: [4, 1, 2, 5, 0, 3] });
  });

  // The widths a browser gives the parts at 13 px (Segoe UI, Malgun Gothic), the time `240h 59m`
  // and `240시간 59분`. A page of 220 to 420 px leaves the line 138 to 338 px of it; the window
  // suite `scenes-narrow` measures the same in VS Code.
  const MEASURED = {
    "en, local": { control: 100.9, where: 107.4, host: 35.5, elapsed: 51.5 },
    "ko, local": { control: 86.8, where: 85.6, host: 32.4, elapsed: 69.8 },
    "en, desktop": { control: 100.9, where: 107.4, folder: 201.7, elapsed: 51.5 },
    "ko, desktop": { control: 86.8, where: 85.6, folder: 190.3, elapsed: 69.8 },
  };
  it.each(Object.entries(MEASURED))(
    "keeps the time whole at every width from 220 to 420 px (%s)",
    (name, widths) => {
      const parts = Object.entries({ tool: 74.9, model: 93.6, branch: 34.5, ...widths }).map(
        ([kind, width]): MetaPartSize & { kind: string } => ({
          kind,
          width,
          rank: META_RANK[kind] ?? null,
          // The folder itself has 100.3 px, the word between it and the computer 19.9 or 3.2.
          ...(kind === "folder"
            ? { beside: width - 100.3, short: width - 100.3 - (name.startsWith("en") ? 19.9 : 3.2) }
            : {}),
        }),
      );
      const least = LEAST_EM * 11.7;
      for (let page = 220; page <= 420; page++) {
        const room = page - 82;
        const { dropped, cut, short } = fitMeta(parts, room, least);
        const kept = parts.filter((_, index) => !dropped.includes(index));
        const taken = kept.reduce((sum, part) => {
          const index = parts.indexOf(part);
          if (index === cut) return sum + (part.beside ?? 0) + least;
          return sum + (index === short ? part.short! : part.width);
        }, 0);
        expect(taken, `${page} px`).toBeLessThanOrEqual(room + 0.5);
        expect(kept.at(-1)!.kind, `${page} px`).toBe("elapsed");
        // No more leaves than has to: the computer stays wherever it fits beside the time.
        const computer = parts.find((part) => part.kind === "host" || part.kind === "folder")!;
        expect(kept.includes(computer), `${page} px`).toBe(
          (computer.short ?? computer.width) + widths.elapsed <= room + 0.5,
        );
      }
    },
  );

  it("ranks the parts as section 6.4 lists them", () => {
    expect(Object.entries(META_RANK).sort((a, b) => a[1] - b[1])).toEqual([
      ["control", 1],
      ["model", 2],
      ["branch", 3],
      ["where", 4],
      ["tool", 5],
      ["host", 6],
      ["folder", 6],
    ]);
    expect(LEAST_EM).toBeGreaterThanOrEqual(5);
  });

  it("marks the parts in the header, in English and Korean, every part in the tooltip", () => {
    room = 400;
    const view = mountSession(driven());
    const all =
      "Claude Code · claude-sonnet-5 · main · Driven by LEMON · Direct in this folder · Local · 6m 12s";
    expect(meta(view.container).getAttribute("title")).toBe(all);
    expect(fits(view.container)).toEqual({
      tool: undefined,
      model: "drop",
      branch: undefined,
      control: "drop",
      where: undefined,
      host: undefined,
      elapsed: undefined,
    });
    // The words stay in the DOM: only the stylesheet takes a dropped part out of the line.
    expect(meta(view.container).textContent).toBe(all);
    view.language("ko");
    expect(meta(view.container).getAttribute("title")).toContain("LEMON이 실행");
    expect(fits(view.container)).toMatchObject({ model: "drop", control: "drop" });
  });

  it("leaves the computer of a desktop session in the line when its folder has no room", () => {
    const state = driven();
    const local = state.workspaces[0]!.workspace;
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop" });
    state.workspaces.push({
      host: "desktop",
      workspace: { ...local, root: "/home/ada/code/expense-cli" },
    });
    state.selected!.host = "desktop";
    room = 330;
    const view = mountSession(state);
    // Its words are parts of their own, so the stylesheet can leave the computer alone.
    const words = (selector: string) =>
      Array.from(meta(view.container).querySelectorAll(selector), (part) => part.textContent);
    expect(words(".rm-folder")).toEqual(["~/code/expense-cli"]);
    expect(words(".rm-folder-words")).toEqual([" on "]);
    expect(words(".rm-host-chip")).toEqual(["desktop"]);
    expect(fits(view.container)).toMatchObject({ where: "drop", tool: "drop", elapsed: undefined });
    const remote = readFileSync(join(process.cwd(), "extension/webview/remote/remote.css"), "utf8");
    expect(rule(remote, /\[data-fit="cut"\] \.rm-folder/)).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(remote, /\[data-fit="cut"\] :is\(\.rm-folder-words, \.rm-host-chip\)/)).toMatch(
      /flex:\s*none/,
    );
    expect(rule(remote, /\[data-fit="short"\] :is\(\.rm-folder, \.rm-folder-words\)/)).toMatch(
      /display:\s*none/,
    );
  });

  it("fits again when the line gets room, and cuts at most one part", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly done: () => void;
        constructor(done: () => void) {
          this.done = done;
        }
        observe() {
          observers.push(this.done);
        }
        disconnect() {}
      },
    );
    room = 300;
    const view = mountSession(driven());
    expect(fits(view.container)).toMatchObject({
      control: "drop",
      model: "drop",
      branch: "drop",
      where: "cut",
    });
    room = 1000;
    for (const done of observers) done();
    expect(Object.values(fits(view.container)).filter(Boolean)).toEqual([]);
    room = 520;
    for (const done of observers) done();
    expect(fits(view.container)).toMatchObject({ control: "drop", model: undefined });
    vi.unstubAllGlobals();
  });

  it("takes a dropped part out of the line, lets only a cut part shrink, and no part by weight", () => {
    expect(rule(webview, /\.session-meta-part/, "first")).toMatch(/flex:\s*none/);
    expect(rule(webview, /\.session-meta-part\[data-fit="cut"\]/)).toMatch(/flex:\s*0 1 auto/);
    expect(rule(webview, /\.session-meta-part\[data-fit="drop"\]/)).toMatch(/display:\s*none/);
    expect(rule(webview, /\.session-meta-text/)).toMatch(/text-overflow:\s*ellipsis/);
    // The shrink weights that cut every part a little (`claude-son··· · m···`) are gone: only a
    // part marked `cut` may shrink.
    const flexed = Array.from(
      webview.matchAll(/(?<=^|\}|\*\/)\s*(\.session-meta-part[^{]*?)\s*\{([^}]*)\}/g),
    )
      .filter((found) => /flex:/.test(found[2]!))
      .map((found) => found[1]);
    expect(flexed).toEqual([".session-meta-part", '.session-meta-part[data-fit="cut"]']);
    // Beside the controls the title column grows from its 22em basis to all the room they leave.
    expect(rule(webview, /\.session-live-identity/, "first")).toMatch(/flex:\s*1 1 22em/);
  });
});

describe("session-stop-menu: the Stop menu is a layer", () => {
  let shown: HTMLElement[] = [];
  let show: ReturnType<typeof vi.fn>;
  let hide: ReturnType<typeof vi.fn>;
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const saved = { show: proto.showPopover, hide: proto.hidePopover };

  beforeEach(() => {
    shown = [];
    show = vi.fn(function (this: HTMLElement) {
      shown.push(this);
    });
    hide = vi.fn(function (this: HTMLElement) {
      shown = shown.filter((element) => element !== this);
    });
    proto.showPopover = show;
    proto.hidePopover = hide;
    Object.defineProperty(document.documentElement, "clientWidth", {
      configurable: true,
      value: 1000,
    });
    Object.defineProperty(document.documentElement, "clientHeight", {
      configurable: true,
      value: 700,
    });
  });

  afterEach(() => {
    proto.showPopover = saved.show;
    proto.hidePopover = saved.hide;
    delete (document.documentElement as unknown as Record<string, unknown>).clientWidth;
    delete (document.documentElement as unknown as Record<string, unknown>).clientHeight;
  });

  /** Clicks Stop with its summary at `at`; the layer is 150 by 60 px. */
  function open(container: HTMLElement, at: { top: number; right: number }) {
    const details = container.querySelector("details.session-stop") as HTMLDetailsElement;
    const summary = details.querySelector(":scope > summary") as HTMLElement;
    const layer = details.querySelector(".session-popup-content") as HTMLElement;
    summary.getBoundingClientRect = () =>
      ({
        ...box(80),
        top: at.top,
        bottom: at.top + 24,
        left: at.right - 80,
        right: at.right,
      }) as DOMRect;
    Object.defineProperty(layer, "offsetWidth", { configurable: true, value: 150 });
    Object.defineProperty(layer, "scrollHeight", { configurable: true, value: 60 });
    fireEvent.click(summary);
    return { details, summary, layer };
  }

  it("opens in the top layer under its button, placed in the window's coordinates", () => {
    const view = mountSession(driven());
    const header = view.container.querySelector(".session-live-header") as HTMLElement;
    const before = header.innerHTML;
    const { details, summary, layer } = open(view.container, { top: 40, right: 880 });
    // The layer is up as soon as the details opens, not a frame later on its toggle event.
    expect(details.open).toBe(true);
    expect(layer.getAttribute("popover")).toBe("manual");
    expect(shown).toEqual([layer]);
    expect([layer.style.top, layer.style.left]).toEqual(["67px", "730px"]);
    // Nothing of the header changes but the details' own `open` and the layer's place.
    const after = header.innerHTML.replace(/ open=""/, "").replace(/ style="[^"]*"/, "");
    expect(after).toBe(before);
    fireEvent.click(summary);
    expect(details.open).toBe(false);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([]);
    // A details a script opens is followed on its toggle event.
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(shown).toEqual([layer]);
    details.open = false;
    fireEvent(details, new Event("toggle"));
    expect(shown).toEqual([]);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("opens above its button at the window's bottom edge, and inside the window", () => {
    const view = mountSession(driven());
    const { layer } = open(view.container, { top: 650, right: 100 });
    expect([layer.style.top, layer.style.left]).toEqual(["587px", "4px"]);
  });

  it("closes on Escape and on a chosen item, the focus back on Stop", () => {
    const view = mountSession(driven());
    const first = open(view.container, { top: 40, right: 880 });
    // jsdom does not put the layer in the top layer, so it reads the buttons as hidden.
    const items = Array.from(first.layer.querySelectorAll("button"));
    expect(items.map((item) => item.textContent)).toEqual([
      english["session.interrupt"],
      english["session.end"],
    ]);
    fireEvent.keyDown(items[0]!, { key: "Escape" });
    expect(first.details.open).toBe(false);
    expect(shown).toEqual([]);
    expect(document.activeElement).toBe(first.summary);
    const again = open(view.container, { top: 40, right: 880 });
    expect(shown).toEqual([again.layer]);
    fireEvent.click(again.layer.querySelector("button")!);
    expect(again.details.open).toBe(false);
    expect(shown).toEqual([]);
    expect(document.activeElement).toBe(again.summary);
    expect(view.posted.some((message) => message.type === "interrupt")).toBe(true);
  });

  it("places a menu by the rule of section 6.4", () => {
    const view = { width: 1000, height: 700 };
    const menu = { width: 150, height: 60 };
    const anchor = (top: number, right: number) => ({
      top,
      bottom: top + 24,
      left: right - 80,
      right,
    });
    expect(stopMenuPlace(anchor(40, 880), menu, view)).toEqual({
      top: 67,
      left: 730,
      maxHeight: null,
    });
    expect(stopMenuPlace(anchor(650, 880), menu, view)).toMatchObject({ top: 587 });
    expect(stopMenuPlace(anchor(40, 999), { width: 150, height: 60 }, view).left).toBe(846);
    // Right to left, the menu starts at the button's start edge.
    expect(stopMenuPlace(anchor(40, 880), menu, view, true).left).toBe(800);
    // A menu taller than either side keeps the larger one and scrolls.
    expect(stopMenuPlace(anchor(300, 880), { width: 150, height: 600 }, view)).toEqual({
      top: 327,
      left: 730,
      maxHeight: 369,
    });
  });

  it("is fixed in the top layer, and no box of the header contains it", () => {
    const layer = rule(webview, /\.session-stop > \.session-popup-content/);
    expect(layer).toMatch(/position:\s*fixed/);
    expect(layer).toMatch(/inset:\s*auto/);
    expect(layer).toMatch(/margin:\s*0/);
    expect(rule(webview, /\.session-stop > \.session-popup-content:not\(:popover-open\)/)).toMatch(
      /display:\s*none/,
    );
    expect(rule(webview, /\.session-stop/)).toMatch(/position:\s*static/);
    // The old rule hung the menu under the header's controls, inside the header's scroll width.
    expect(webview).not.toMatch(/\.session-live-controls \.session-popup-content/);
    for (const box of [/\.session-live-header/, /\.session-live-controls/]) {
      expect(rule(webview, box, "first")).not.toMatch(/position:|transform|contain:/);
    }
  });
});
