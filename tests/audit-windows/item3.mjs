// Item 3: the window. Every menu item, the panels, keyboard only, search, split, diff,
// multi-select, group move, undo and redo, a wrong-type connection, zoom, pan, fold and fit.
// The hunt is for a control that does nothing without saying so, or that claims a false success.
import {
  Item,
  boxProcesses,
  closeDialogs,
  delay,
  launch,
  quit,
  result,
  windowsOf,
} from "./lib.mjs";
import { profileOf } from "./item4.mjs";
import { bottomTab, card, dragCard, grabPoint, newProject, revealNode, rightTab } from "./ui.mjs";

const NAME = "Window lab";

/** What a person can see of the window's state, in one object. */
async function observe(page) {
  return page.evaluate(() => {
    const text = (e) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
    const named = (e) =>
      e.getAttribute("aria-label") ??
      text(document.getElementById(e.getAttribute("aria-labelledby") ?? "") ?? null);
    return {
      dialogs: [...document.querySelectorAll("[role=dialog]")].map(named),
      regions: [...document.querySelectorAll("[role=region][aria-label], aside[aria-label]")]
        .map((e) => e.getAttribute("aria-label"))
        .sort(),
      tabs: [...document.querySelectorAll("[role=tab][aria-selected=true]")].map(text).sort(),
      density: document.querySelector("[data-density]")?.getAttribute("data-density") ?? "",
      rowHeight: Math.round(
        (document.querySelector(".side-row, [role=toolbar]")?.getBoundingClientRect().height ?? 0) *
          10,
      ),
      look:
        document.documentElement.className +
        " " +
        JSON.stringify({ ...document.documentElement.dataset }) +
        JSON.stringify({ ...document.body.dataset }),
      zoom: text(document.querySelector("output[aria-label=Zoom]")),
      viewport: document.querySelector(".react-flow__viewport")?.getAttribute("style") ?? "",
      selected: [...document.querySelectorAll(".react-flow__node.selected")]
        .map((n) => n.getAttribute("data-id"))
        .sort(),
      folded: [...document.querySelectorAll("[role=group][aria-label$=', folded']")].length,
      nodes: document.querySelectorAll(".react-flow__node").length,
      notices: text(document.querySelector(".notices")),
      pressed: [...document.querySelectorAll("[aria-pressed=true]")]
        .map((b) => b.getAttribute("aria-label") ?? text(b))
        .sort(),
      menuOpen: !!document.querySelector("[role=menu]"),
      status: text(document.querySelector("footer.statusbar")),
      editors: [...document.querySelectorAll("[role=tab]")].map(text).filter((t) => /\.mjs/.test(t))
        .length,
      code: document.querySelectorAll("pre, .code-view, .cm-editor").length,
    };
  });
}
function changed(a, b) {
  return Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

export async function item3(ctx) {
  const it = new Item(3, "The window");
  const profile = profileOf(ctx.box, "3");
  const run = await launch(profile);
  const page = run.page;
  page.setDefaultTimeout(8000);
  /** Close whatever is open: native dialogs, menus, dialogs. */
  const settle = async () => {
    closeDialogs(boxProcesses(ctx.box).map((p) => p.pid));
    for (let i = 0; i < 4; i++) {
      if (!(await page.locator("[role=dialog], [role=menu]").count())) break;
      await page.keyboard.press("Escape");
      await delay(200);
    }
  };
  const why = (error) => {
    const lines = String(error?.message ?? error)
      .split("\n")
      .map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim());
    const waiting = lines.find((l) => l.startsWith("- waiting for")) ?? "";
    return (lines[0].slice(0, 100) + " " + waiting.slice(0, 160)).trim();
  };
  const part = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      it.note("not checked: " + name + ": " + why(error));
    }
    await settle();
  };
  try {
    await newProject(page, { template: "Frame lab sample", name: NAME });
    const project = (await result(page, "project.list")).projects.find((p) => p.name === NAME).id;
    const blueprint = async () => (await result(page, "project.open", { project })).blueprint;
    const b0 = await blueprint();
    const resolver = b0.nodes.find((n) => n.kind === "resolver");
    const sources = b0.nodes.filter((n) => n.kind === "source");
    const check = b0.nodes.find((n) => n.kind === "check");

    // ---- every menu item -----------------------------------------------------------------------
    await part("every menu item", async () => {
      const tops = ["File", "Edit", "View", "Graph", "Run", "Help"];
      const rows = [];
      const skip = new Set(["Close Window"]);
      for (const top of tops) {
        await page.getByRole("menuitem", { name: top, exact: true }).click();
        await page.locator("[role=menu]").first().waitFor({ timeout: 5000 });
        const entries = await page.locator("[role=menu] [role=menuitem]").evaluateAll((els) =>
          els.map((e) => ({
            title: (e.querySelector("span")?.textContent ?? e.textContent ?? "").trim(),
            off: e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled"),
            why: e.getAttribute("aria-description") ?? e.getAttribute("title") ?? "",
          })),
        );
        await page.keyboard.press("Escape");
        for (const entry of entries) {
          if (skip.has(entry.title)) {
            rows.push({
              top,
              ...entry,
              effect: "not chosen: it closes the window (item 1 checks it)",
            });
            continue;
          }
          try {
            await chooseEntry(top, entry);
          } catch (error) {
            rows.push({
              top,
              ...entry,
              effect: "audit could not choose it: " + why(error),
              harness: true,
            });
          }
        }
      }
      async function chooseEntry(top, entry) {
        // A selection makes most Edit and Graph items meaningful.
        await settle();
        await revealNode(page, sources[0].title).catch(() => {});
        // Fit needs a view that is not fitted already.
        if (entry.title === "Fit")
          await page
            .getByRole("toolbar", { name: "Blueprint" })
            .getByRole("button", { name: "Zoom In" })
            .click()
            .catch(() => {});
        await delay(200);
        const before = await observe(page);
        const rev0 = (await blueprint()).revision;
        await page.getByRole("menuitem", { name: top, exact: true }).click();
        const item = page
          .locator("[role=menu] [role=menuitem]")
          .filter({ has: page.locator("span", { hasText: entry.title }) })
          .first();
        await item.click({ force: true });
        await delay(700);
        const pids = boxProcesses(ctx.box).map((p) => p.pid);
        const native = windowsOf(pids).filter((w) => w.cls === "#32770");
        const after = await observe(page);
        const rev1 = (await blueprint()).revision;
        const diff = changed(before, after);
        if (rev1 !== rev0) diff.push("revision " + rev0 + "→" + rev1);
        if (native.length)
          diff.push("native dialog " + native[0].title.replace(/[0-9a-f-]{36}/, "<uuid>"));
        rows.push({
          top,
          ...entry,
          effect: diff.join(", ") || "nothing",
          notice: after.notices.slice(0, 120),
        });
        // Put the window back: close dialogs, undo what changed the project.
        await settle();
        if (rev1 !== rev0 && entry.title !== "Undo" && entry.title !== "Redo") {
          await page
            .locator("footer.statusbar")
            .click()
            .catch(() => {});
          await page.keyboard.press("Control+Z");
          await delay(400);
        }
      }
      const silent = rows.filter((r) => !r.off && r.effect === "nothing");
      const unchosen = rows.filter((r) => r.harness);
      if (unchosen.length)
        it.note(
          "Menu items the audit could not choose: " +
            unchosen.map((r) => r.top + " > " + r.title + " (" + r.effect + ")").join("; "),
        );
      const offWithout = rows.filter((r) => r.off && !r.why);
      it.check(
        "every enabled menu item visibly does something; every item that is off says why",
        silent.length === 0 && offWithout.length === 0,
        { silent: [], offWithoutReason: [] },
        {
          items: rows.length,
          silent: silent.map((r) => r.top + " > " + r.title),
          offWithoutReason: offWithout.map((r) => r.top + " > " + r.title),
        },
      );
      it.note(
        "Menu sweep: " +
          rows
            .map((r) => `${r.top} > ${r.title}: ${r.off ? "off (" + r.why + ")" : r.effect}`)
            .join("; "),
      );
    });

    // ---- the activity rail (docs/ui.md, Regions: "Project, Search, Changes, Runs. Changes shows
    // the Changes tab of the bottom panel and Runs shows Sessions in the right panel. This alpha
    // has no Settings view") ----------------------------------------------------------------------
    await part("activity rail", async () => {
      // As a person sees the rail: every button with a box on the screen, by its name.
      const rail = await page
        .getByRole("navigation", { name: "Activity" })
        .getByRole("button")
        .evaluateAll((els) =>
          els
            .filter((e) => {
              const r = e.getBoundingClientRect();
              const style = getComputedStyle(e);
              return (
                r.width > 0 &&
                r.height > 0 &&
                r.bottom > 0 &&
                r.top < innerHeight &&
                style.visibility !== "hidden" &&
                Number(style.opacity) > 0
              );
            })
            .map((e) => (e.getAttribute("aria-label") ?? e.textContent ?? "").trim()),
        );
      const wanted = ["Project", "Search", "Changes", "Runs"];
      const missing = wanted.filter((w) => !rail.includes(w));
      const extra = rail.filter((r) => !wanted.includes(r));
      it.check(
        "the activity rail holds exactly Project, Search, Changes and Runs, in that order (docs/ui.md, Regions)",
        JSON.stringify(rail) === JSON.stringify(wanted),
        wanted,
        { rail, missing, extra },
      );
      if (JSON.stringify(rail) !== JSON.stringify(wanted))
        it.finding("P2", "The activity rail does not hold what docs/ui.md names", {
          repro: "Start LEMON and read the buttons of the 44 px rail at the left edge by role.",
          evidence: { rail, missing, extra },
          effect:
            "docs/ui.md (Regions) names Project, Search, Changes and Runs, and says this alpha has no Settings view.",
        });
    });

    // ---- Changes and Runs on the rail show and hide their views (docs/ui.md, Regions) ----------
    await part("rail Changes and Runs", async () => {
      const nav = page.getByRole("navigation", { name: "Activity" });
      const state = async () =>
        page.evaluate(() => {
          // A panel is a <section> named "Bottom panel" or "Side panel" (its region role is
          // implicit); a hidden panel is not in the page at all.
          const region = (name) => document.querySelector(`section[aria-label="${name}"]`);
          const selected = (name) =>
            [...(region(name)?.querySelectorAll("[role=tab][aria-selected=true]") ?? [])]
              .map((t) => t.textContent.replace(/\s+/g, " ").trim())
              .join(",");
          // The region's one tab panel, named by its tab, has a box on the screen.
          const panelShown = (name, tab) => {
            const panel = region(name)?.querySelector("[role=tabpanel]");
            const by = document.getElementById(panel?.getAttribute("aria-labelledby") ?? "");
            const r = panel?.getBoundingClientRect();
            return (
              (by?.textContent ?? "").trim().startsWith(tab) && !!r && r.width > 0 && r.height > 0
            );
          };
          const pressed = (name) =>
            document
              .querySelector(`nav[aria-label=Activity] button[aria-label="${name}"]`)
              ?.getAttribute("aria-pressed");
          return {
            bottom: !!region("Bottom panel"),
            bottomTab: selected("Bottom panel"),
            changesPanel: panelShown("Bottom panel", "Changes"),
            right: !!region("Side panel"),
            rightTab: selected("Side panel"),
            sessionsPanel: panelShown("Side panel", "Sessions"),
            changesPressed: pressed("Changes"),
            runsPressed: pressed("Runs"),
          };
        });
      // Start from another tab in each panel, so that a press has something to change.
      await bottomTab(page, "Tests");
      await rightTab(page, "Inspector");
      await delay(200);
      const steps = [];
      const press = async (name, label) => {
        await nav.getByRole("button", { name, exact: true }).click();
        await delay(400);
        steps.push({ step: label, ...(await state()) });
        return steps.at(-1);
      };
      steps.push({ step: "start", ...(await state()) });
      const c1 = await press("Changes", "Changes from Tests");
      const c2 = await press("Changes", "Changes again");
      const c3 = await press("Changes", "Changes from hidden");
      const r1 = await press("Runs", "Runs from Inspector");
      const r2 = await press("Runs", "Runs again");
      const r3 = await press("Runs", "Runs from hidden");
      const shownChanges = (s) => s.bottom && /^Changes/.test(s.bottomTab) && s.changesPanel;
      const shownRuns = (s) => s.right && /^Sessions/.test(s.rightTab) && s.sessionsPanel;
      const ok =
        shownChanges(c1) &&
        c1.changesPressed === "true" &&
        !c2.bottom &&
        c2.changesPressed === "false" &&
        shownChanges(c3) &&
        shownRuns(r1) &&
        r1.runsPressed === "true" &&
        !r2.right &&
        r2.runsPressed === "false" &&
        shownRuns(r3);
      it.check(
        "the rail's Changes shows the Changes tab of the bottom panel and hides it again; Runs does the same with Sessions in the right panel",
        ok,
        {
          changes: "shown (pressed), hidden, shown again from hidden",
          runs: "Sessions shown (pressed), hidden, shown again from hidden",
        },
        steps,
      );
      if (!ok)
        it.finding("P2", "The rail's Changes or Runs button does not show and hide its view", {
          repro:
            "Frame lab project, bottom panel on Tests, right panel on Inspector. Press Changes on the rail three times, then Runs three times, and look at the bottom and right panels after each press.",
          evidence: steps,
          effect:
            "docs/ui.md (Regions): Changes shows the Changes tab of the bottom panel and Runs shows Sessions in the right panel.",
        });
    });

    // ---- both side panels and the bottom panel -------------------------------------------------
    await part("panels", async () => {
      const seen = {};
      for (const [name, region] of [
        ["Toggle Left Panel", "Project"],
        ["Toggle Right Panel", "Side panel"],
        ["Toggle Bottom Panel", "Bottom panel"],
      ]) {
        // The left panel is called Project, or Search while the search view is open.
        const present = async () =>
          region === "Project"
            ? (await page.getByRole("complementary", { name: "Project", exact: true }).count()) +
              (await page.getByRole("complementary", { name: "Search", exact: true }).count())
            : await page.getByRole("region", { name: region, exact: true }).count();
        const a = await present();
        await page.getByRole("button", { name, exact: true }).first().click();
        await delay(300);
        const b = await present();
        await page.getByRole("button", { name, exact: true }).first().click();
        await delay(300);
        const c = await present();
        seen[name] = [a, b, c];
      }
      it.check(
        "the left, right and bottom panels hide and come back with their buttons",
        Object.values(seen).every(([a, b, c]) => a !== b && a === c),
        "each toggles away and back",
        seen,
      );
      const right = [];
      for (const tab of ["Inspector", "Decisions", "Sessions"]) {
        const panel = await rightTab(page, tab);
        right.push(tab + ":" + (await panel.isVisible()));
      }
      const bottom = [];
      for (const tab of ["Tests", "Changes", "Impact", "Memory", "Activity"]) {
        const panel = await bottomTab(page, tab);
        bottom.push(tab + ":" + (await panel.isVisible()));
      }
      it.check(
        "every tab of the side panel and the bottom panel shows its panel",
        [...right, ...bottom].every((t) => t.endsWith("true")),
        "all visible",
        { right, bottom },
      );
    });

    // ---- keyboard only ---------------------------------------------------------------------------
    await part("keyboard only", async () => {
      await page.locator("footer.statusbar").click();
      const rev0 = (await blueprint()).revision;
      await page.keyboard.press("Control+K");
      const field = page.getByRole("combobox", { name: "Find a command, node or project" });
      await field.waitFor({ timeout: 5000 });
      await page.keyboard.type("Add Feature");
      await delay(300);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Add Node" });
      await dialog.waitFor({ timeout: 5000 });
      await page.keyboard.type("Keyboard note");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached", timeout: 5000 });
      await delay(400);
      const added = (await blueprint()).nodes.find((n) => n.title === "Keyboard note");
      await page.keyboard.press("Control+I");
      await page.getByRole("dialog", { name: "Instruct" }).waitFor({ timeout: 5000 });
      await page.keyboard.type("rename Keyboard note to Typed note");
      await delay(200);
      await page.keyboard.press("Enter");
      await page
        .getByRole("dialog", { name: "Instruct" })
        .waitFor({ state: "detached", timeout: 5000 });
      await delay(400);
      const renamed = (await blueprint()).nodes.find((n) => n.id === added?.id)?.title;
      await page.keyboard.press("F1");
      const help = page.getByRole("dialog", { name: "Keyboard Shortcuts" });
      await help.waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await help.waitFor({ state: "detached", timeout: 5000 });
      // Tab from the top reaches the menus, the canvas, the panels and the status bar.
      await page.keyboard.press("Control+Z");
      await delay(400);
      const undone = (await blueprint()).nodes.find((n) => n.id === added?.id)?.title;
      await page.keyboard.press("Control+Shift+Z");
      await delay(400);
      const redone = (await blueprint()).nodes.find((n) => n.id === added?.id)?.title;
      const stops = new Set();
      await page.locator("body").press("Tab");
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press("Tab");
        stops.add(
          await page.evaluate(() => {
            const a = document.activeElement;
            const zone = a?.closest(
              "[role=menubar], [role=toolbar], .react-flow, [role=region], aside, footer, header",
            );
            return zone
              ? (zone.getAttribute("aria-label") ??
                  zone.getAttribute("role") ??
                  zone.tagName.toLowerCase())
              : a?.tagName.toLowerCase();
          }),
        );
      }
      it.check(
        "with the keyboard only: command field adds a node, Instruct renames it, F1 opens help, Escape closes it, Ctrl+Z and Ctrl+Shift+Z undo and redo",
        !!added &&
          renamed === "Typed note" &&
          undone === "Keyboard note" &&
          redone === "Typed note" &&
          (await blueprint()).revision > rev0,
        { added: true, renamed: "Typed note", undo: "Keyboard note", redo: "Typed note" },
        { added: !!added, renamed, undone, redone, tabZones: [...stops] },
      );
    });

    // ---- search ----------------------------------------------------------------------------------
    await part("search", async () => {
      await page.keyboard.press("Control+Shift+F");
      const box = page
        .getByRole("searchbox")
        .or(page.getByRole("complementary", { name: "Search" }).getByRole("textbox"))
        .first();
      await box.waitFor({ timeout: 5000 });
      await box.fill(check.title.slice(0, 6));
      await delay(500);
      const hits = await page
        .getByRole("complementary", { name: "Search" })
        .getByRole("button")
        .allInnerTexts();
      const hit = page
        .getByRole("complementary", { name: "Search" })
        .getByRole("button", { name: new RegExp(check.title) })
        .first();
      await hit.click();
      await delay(400);
      const inspector = await rightTab(page, "Inspector");
      const shown = await inspector
        .getByRole("textbox", { name: "Title" })
        .inputValue()
        .catch(() => null);
      await box.fill("zzzz-no-such-thing");
      await delay(400);
      const none = await page.getByRole("complementary", { name: "Search" }).innerText();
      it.check(
        "Search finds a node by part of its title, opens it in the Inspector, and says when nothing matches",
        shown === check.title && /no |nothing/i.test(none),
        { inspector: check.title, empty: "says nothing matches" },
        {
          hits: hits.slice(0, 6),
          inspector: shown,
          empty: none.replace(/\s+/g, " ").slice(0, 120),
        },
      );
      await page.keyboard.press("Control+Shift+F");
      await page
        .getByRole("button", { name: "Toggle Left Panel" })
        .first()
        .click()
        .catch(() => {});
      await page
        .getByRole("button", { name: "Toggle Left Panel" })
        .first()
        .click()
        .catch(() => {});
    });

    // ---- split and diff --------------------------------------------------------------------------
    await part("split and diff", async () => {
      // The button toggles: press it, see the state flip, and end with the split shown.
      const splitButton = page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Code Split" });
      const first = await observe(page);
      await splitButton.click();
      await delay(500);
      let split = await observe(page);
      const flipped =
        first.pressed.includes("Code Split") !== split.pressed.includes("Code Split") &&
        first.code !== split.code;
      if (!split.pressed.includes("Code Split")) {
        await splitButton.click();
        await delay(500);
        split = await observe(page);
      }
      const before = { pressed: flipped ? [] : ["Code Split"] };
      const impact = await bottomTab(page, "Impact");
      await revealNode(page, resolver.title);
      await impact.getByRole("button", { name: "Suggest a correction" }).click();
      await impact.getByRole("button", { name: "Preview", exact: true }).click();
      await impact.getByText("Preview. Nothing has changed.").waitFor({ timeout: 10000 });
      await delay(500);
      const copy = await page
        .getByRole("button", { name: /Copy diff|Copy/ })
        .first()
        .innerText()
        .catch(() => "");
      const marks = await page
        .locator(
          "section[aria-label='Generated code'] .code-line.add, section[aria-label='Generated code'] .code-line.remove",
        )
        .count();
      it.check(
        "Code Split shows the code beside the canvas, and a preview shows a diff there",
        split.pressed.includes("Code Split") &&
          !before.pressed.includes("Code Split") &&
          /diff/i.test(copy) &&
          marks > 0,
        { pressed: true, copy: "Copy diff", marks: ">0" },
        { pressed: split.pressed, copy, marks },
      );
      await impact
        .getByRole("button", { name: "Discard" })
        .click()
        .catch(() => {});
      await page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Code Split" })
        .click();
    });

    // ---- multi-select and group move -------------------------------------------------------------
    await part("multi-select and group move", async () => {
      await page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Fit" })
        .click();
      await delay(500);
      const b1 = await blueprint();
      const [s1, s2] = sources;
      // At a low fit zoom the card titles drop out: click a point of each card that is reachable.
      const p1 = await grabPoint(page, s1.title, s1.kind);
      const p2 = await grabPoint(page, s2.title, s2.kind);
      await page.mouse.click(p1.x, p1.y);
      await page.keyboard.down("Shift");
      await page.mouse.click(p2.x, p2.y);
      await page.keyboard.up("Shift");
      await delay(200);
      const picked = (await observe(page)).selected;
      await dragCard(page, s1.title, s1.kind, 40, 70);
      await delay(600);
      const b2 = await blueprint();
      const d = (n) => {
        const a = b1.nodes.find((x) => x.id === n.id);
        const z = b2.nodes.find((x) => x.id === n.id);
        return [Math.round(z.x - a.x), Math.round(z.y - a.y)];
      };
      const others = b2.nodes
        .filter((n) => n.id !== s1.id && n.id !== s2.id)
        .filter((n) => {
          const a = b1.nodes.find((x) => x.id === n.id);
          return a.x !== n.x || a.y !== n.y;
        });
      it.check(
        "Shift-click selects two cards and dragging one moves both by the same amount in one change",
        picked.length === 2 &&
          JSON.stringify(d(s1)) === JSON.stringify(d(s2)) &&
          d(s1).some((v) => v !== 0) &&
          others.length === 0 &&
          b2.revision === b1.revision + 1,
        { selected: 2, sameDelta: true, revisions: 1 },
        {
          selected: picked.length,
          deltas: [d(s1), d(s2)],
          othersMoved: others.length,
          revisions: b2.revision - b1.revision,
        },
      );
    });

    // ---- a wrong-type connection -------------------------------------------------------------
    await part("wrong-type connection", async () => {
      await page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Fit" })
        .click();
      await delay(500);
      const b1 = await blueprint();
      // groups (an output of the resolver) dropped on issues (an input of the check): wrong type.
      const from = card(page, resolver.title, resolver.kind).getByLabel(/^Output groups/);
      const to = card(page, check.title, check.kind).getByLabel(/^Input issues/);
      const a = await from.boundingBox();
      const z = await to.boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 12 });
      await page.mouse.up();
      await delay(700);
      const b2 = await blueprint();
      const notice = (await observe(page)).notices;
      it.check(
        "dropping a groups cable on an issues input is refused with a reason, and nothing is stored",
        b2.edges.length === b1.edges.length && b2.revision === b1.revision && notice.length > 0,
        { edges: "unchanged", notice: "a reason" },
        {
          edges: b2.edges.length - b1.edges.length,
          revision: b2.revision - b1.revision,
          notice: notice.slice(0, 160),
        },
      );
    });

    // ---- zoom, pan, fold, fit --------------------------------------------------------------------
    await part("zoom, pan, fold, fit", async () => {
      const tb = page.getByRole("toolbar", { name: "Blueprint" });
      const rev0 = (await blueprint()).revision;
      const z0 = (await observe(page)).zoom;
      await tb.getByRole("button", { name: "Zoom In" }).click();
      await delay(400);
      const z1 = (await observe(page)).zoom;
      await tb.getByRole("button", { name: "Zoom Out" }).click();
      await tb.getByRole("button", { name: "Zoom Out" }).click();
      await delay(400);
      const z2 = (await observe(page)).zoom;
      const v0 = (await observe(page)).viewport;
      const pane = await page.locator(".react-flow__pane").boundingBox();
      // Pan by dragging an empty spot of the canvas near its bottom right corner.
      const px = pane.x + pane.width - 30;
      const py = pane.y + pane.height - 30;
      await page.mouse.move(px, py);
      await page.mouse.down();
      await page.mouse.move(px - 120, py - 60, { steps: 8 });
      await page.mouse.up();
      await delay(300);
      const v1 = (await observe(page)).viewport;
      await tb.getByRole("button", { name: "Fit" }).click();
      await delay(500);
      const fit = await observe(page);
      const inside = await page.evaluate(() => {
        const pane = document.querySelector(".react-flow__pane").getBoundingClientRect();
        return [...document.querySelectorAll(".react-flow__node")].every((n) => {
          const r = n.getBoundingClientRect();
          return (
            r.left >= pane.left - 1 &&
            r.right <= pane.right + 1 &&
            r.top >= pane.top - 1 &&
            r.bottom <= pane.bottom + 1
          );
        });
      });
      await revealNode(page, check.title);
      await page
        .locator(".react-flow")
        .first()
        .focus()
        .catch(() => {});
      await card(page, check.title, check.kind)
        .focus()
        .catch(() => {});
      await page.keyboard.press("c");
      await delay(500);
      const folded = (await blueprint()).nodes.find((n) => n.id === check.id).folded;
      const rev1 = (await blueprint()).revision;
      it.check(
        "zoom in and out change the zoom, a drag on empty canvas pans, Fit shows every card, C folds the selection; only the fold is stored",
        z1 !== z0 && z2 !== z1 && v1 !== v0 && inside && folded === true && rev1 === rev0 + 1,
        { zoom: "changes", pan: "moves", fit: "all cards inside", fold: true, revisions: 1 },
        {
          zoom: [z0, z1, z2, fit.zoom],
          panned: v1 !== v0,
          fitInside: inside,
          folded,
          revisions: rev1 - rev0,
        },
      );
    });
  } finally {
    closeDialogs(boxProcesses(ctx.box).map((p) => p.pid));
    await quit(run);
  }
  return it.settle();
}
