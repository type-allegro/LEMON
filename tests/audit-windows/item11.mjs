// Item 11: ease of use. Window sizes and scales, Korean IME in a title, in Instruct and in Search,
// visible focus that returns after a dialog, and ports that the pointer can hit at the fit zoom.
import { Item, delay, launch, quit, result } from "./lib.mjs";
import { profileOf } from "./item4.mjs";
import { addNode, bottomTab, card, newProject, revealNode, rightTab } from "./ui.mjs";

const NAME = "Comfort lab";

/** Text that wraps where one line is meant, text cut without an ellipsis, controls that overlap. */
function layoutProblems() {
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return (
      r.width > 0 &&
      r.height > 0 &&
      s.visibility !== "hidden" &&
      r.right > 0 &&
      r.bottom > 0 &&
      r.left < innerWidth &&
      r.top < innerHeight
    );
  };
  const label = (e) =>
    (e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
  const where = (e) =>
    e
      .closest(
        "[role=menubar], [role=toolbar], footer, header, aside, [role=region], [role=dialog]",
      )
      ?.getAttribute("aria-label") ??
    e.closest("footer, header, aside")?.tagName.toLowerCase() ??
    "";
  const out = { wrapped: [], cut: [], overlap: [], offscreen: [] };
  const onCanvas = (e) => !!e.closest(".react-flow__viewport");
  // Text meant only for screen readers (a 1 px clipped box) is not seen and not judged.
  const hidden = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const r = a.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return true;
    }
    return false;
  };
  // One-line controls whose text runs over more than one line.
  for (const e of document.querySelectorAll(
    "button, [role=tab], [role=menuitem], footer.statusbar *, [role=toolbar] > *, .side-row, .crumbs, label > span",
  )) {
    if (!visible(e) || onCanvas(e)) continue;
    const lines = [];
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement || hidden(n.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width > 1) lines.push(r);
    }
    // Wrapped: two pieces of text that sit one above the other without sharing a line.
    const stacked = lines.some((a) => lines.some((b) => b.top >= a.bottom - 1));
    if (stacked) out.wrapped.push(where(e) + ": " + label(e));
  }
  // Text clipped by an ancestor that hides overflow, with no ellipsis on the way.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const owner = n.parentElement;
    if (!owner || !n.textContent.trim() || !visible(owner) || hidden(owner)) continue;
    if (owner.closest("pre, textarea, [role=log], .runs-body, .code-view, .cm-editor, svg"))
      continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1);
    if (!rects.length) continue;
    const right = Math.max(...rects.map((r) => r.right));
    const left = Math.min(...rects.map((r) => r.left));
    let ellipsis = false;
    for (let a = owner; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.textOverflow === "ellipsis") ellipsis = true;
      if (
        a.classList.contains("react-flow__pane") ||
        a.classList.contains("react-flow__renderer") ||
        a.classList.contains("react-flow")
      )
        break;
      if (s.overflowX === "auto" || s.overflowX === "scroll") break;
      if (s.overflowX === "hidden" || s.overflowX === "clip") {
        const box = a.getBoundingClientRect();
        if ((right > box.right + 1 || left < box.left - 1) && !ellipsis)
          out.cut.push(where(owner) + ": " + n.textContent.trim().slice(0, 50));
        break;
      }
    }
    // Text outside the window itself.
    if (!onCanvas(owner) && (right > innerWidth + 1 || left < -1))
      out.offscreen.push(where(owner) + ": " + n.textContent.trim().slice(0, 40));
  }
  // Interactive controls drawn over each other (the topmost one hides the other).
  const controls = [
    ...document.querySelectorAll("button, [role=tab], [role=menuitem], input, select, textarea"),
  ]
    .filter(visible)
    .filter((e) => !onCanvas(e));
  for (let i = 0; i < controls.length; i++)
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i];
      const b = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      const p = a.getBoundingClientRect();
      const q = b.getBoundingClientRect();
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (w > 2 && h > 2) out.overlap.push(label(a) + " × " + label(b));
    }
  for (const k of Object.keys(out)) out[k] = [...new Set(out[k])];
  return out;
}

export async function item11(ctx) {
  const it = new Item(11, "Ease of use");
  const part = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      const line = String(error?.message ?? error)
        .split("\n")[0]
        .slice(0, 160);
      it.note("not checked: " + name + ": " + line);
    }
  };

  // ---- sizes and scales ---------------------------------------------------------------------------
  const layouts = [];
  for (const scale of [1, 1.5, 2]) {
    await part("scale " + scale, async () => {
      const profile = profileOf(ctx.box, "11-" + scale);
      const run = await launch(profile, { args: ["--force-device-scale-factor=" + scale] });
      const page = run.page;
      try {
        await newProject(page, {
          template: "Frame lab sample",
          name: "A rather long project name for layout checks",
        });
        await rightTab(page, "Inspector");
        await bottomTab(page, "Tests");
        for (const [w, h] of [
          [880, 560],
          [1280, 800],
        ]) {
          await run.app.evaluate(
            ({ BrowserWindow }, size) => {
              const win = BrowserWindow.getAllWindows()[0];
              win.unmaximize();
              win.setSize(size[0], size[1]);
            },
            [w, h],
          );
          await delay(900);
          const inner = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
          const problems = await page.evaluate(layoutProblems);
          const failing = await page
            .getByRole("list", { name: "Checks" })
            .isVisible()
            .catch(() => false);
          layouts.push({
            scale,
            size: w + "x" + h,
            inner,
            failingCheckVisible: failing,
            ...problems,
          });
        }
      } finally {
        await quit(run);
      }
    });
  }
  const bad = layouts.filter(
    (l) => l.wrapped.length || l.cut.length || l.overlap.length || l.offscreen.length,
  );
  it.check(
    "880x560 and 1280x800 at scale 1, 1.5 and 2: nothing wraps, overlaps or is cut without an ellipsis",
    layouts.length === 6 && bad.length === 0,
    "six layouts without problems",
    layouts.map((l) => ({
      at: l.scale + "x " + l.size,
      inner: l.inner.join("x"),
      wrapped: l.wrapped.slice(0, 6),
      cut: l.cut.slice(0, 6),
      overlap: l.overlap.slice(0, 4),
      offscreen: l.offscreen.slice(0, 4),
    })),
  );

  // ---- one window for IME, focus and ports ------------------------------------------------------
  const profile = profileOf(ctx.box, "11");
  const run = await launch(profile);
  const page = run.page;
  try {
    await newProject(page, { template: "Frame lab sample", name: NAME });
    const project = (await result(page, "project.list")).projects.find((p) => p.name === NAME).id;
    const blueprint = async () => (await result(page, "project.open", { project })).blueprint;
    const b0 = await blueprint();
    const gallery = b0.nodes.find((n) => n.kind === "gallery") ?? b0.nodes.at(-1);
    const cdp = await page.context().newCDPSession(page);
    // Record what the page receives, to show the Enter really arrived during composition.
    await page.evaluate(() => {
      window.__keys = [];
      document.addEventListener(
        "keydown",
        (e) =>
          e.key === "Enter" && window.__keys.push({ composing: e.isComposing, code: e.keyCode }),
        true,
      );
    });
    const compose = async (steps) => {
      for (const text of steps)
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
    };
    const enterWhileComposing = () =>
      cdp
        .send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
        })
        .then(() =>
          cdp.send("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Enter",
            code: "Enter",
            windowsVirtualKeyCode: 13,
            nativeVirtualKeyCode: 13,
          }),
        );
    const commit = (text) => cdp.send("Input.insertText", { text });

    await part("Korean IME in a title", async () => {
      await revealNode(page, gallery.title);
      const inspector = await rightTab(page, "Inspector");
      const title = inspector.getByRole("textbox", { name: "Title" });
      await title.click();
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Delete");
      const rev0 = (await blueprint()).revision;
      await compose(["ㅂ", "버", "벌", "벌ㅌ", "벌토", "벌통"]);
      await enterWhileComposing();
      await delay(500);
      const during = await blueprint();
      await commit("벌통");
      await page.keyboard.type(" 사진");
      await page.keyboard.press("Enter");
      await delay(600);
      const after = await blueprint();
      it.check(
        "Korean IME in a node title: Enter during composition commits nothing; the composed title is stored whole",
        during.revision === rev0 &&
          after.nodes.find((n) => n.id === gallery.id).title === "벌통 사진",
        { duringComposition: "no change", stored: "벌통 사진" },
        {
          revisionsDuring: during.revision - rev0,
          stored: after.nodes.find((n) => n.id === gallery.id).title,
          keys: await page.evaluate(() => window.__keys.splice(0)),
        },
      );
    });

    await part("Korean IME in Instruct", async () => {
      await page.locator("footer.statusbar").click();
      await page.keyboard.press("Control+I");
      const dialog = page.getByRole("dialog", { name: "Instruct" });
      await dialog.waitFor({ timeout: 5000 });
      await dialog.getByRole("textbox", { name: "Instruction" }).click();
      await page.keyboard.type("rename 벌통 사진 to ");
      const rev0 = (await blueprint()).revision;
      await compose(["ㄱ", "기", "길", "기로", "기록"]);
      await enterWhileComposing();
      await delay(600);
      const open = await dialog.isVisible();
      const during = await blueprint();
      await commit("기록");
      await delay(200);
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
      await delay(500);
      const after = await blueprint();
      it.check(
        "Korean IME in Instruct: Enter during composition does not apply; after the commit Enter applies the Korean title",
        open &&
          during.revision === rev0 &&
          after.nodes.find((n) => n.id === gallery.id).title === "기록",
        { openDuring: true, appliedDuring: false, stored: "기록" },
        {
          openDuring: open,
          revisionsDuring: during.revision - rev0,
          stored: after.nodes.find((n) => n.id === gallery.id).title,
          keys: await page.evaluate(() => window.__keys.splice(0)),
        },
      );
    });

    await part("Korean IME in Search", async () => {
      await page.locator("footer.statusbar").click();
      await page.keyboard.press("Control+Shift+F");
      const side = page.getByRole("complementary", { name: "Search" });
      const box = side.getByRole("searchbox").or(side.getByRole("textbox")).first();
      await box.waitFor({ timeout: 5000 });
      await box.click();
      const selected0 = await page.locator(".react-flow__node.selected").count();
      await compose(["ㄱ", "기", "길", "기로", "기록"]);
      await enterWhileComposing();
      await delay(400);
      const selectedDuring = await page.locator(".react-flow__node.selected").count();
      const valueDuring = await box.inputValue();
      await commit("기록");
      await delay(500);
      const hits = await side.getByRole("button").allInnerTexts();
      it.check(
        "Korean IME in Search: Enter during composition opens nothing; the committed word finds the node",
        selectedDuring === selected0 && hits.some((h) => h.includes("기록")),
        { duringComposition: "nothing opened", found: "기록" },
        {
          valueDuring,
          selectedBefore: selected0,
          selectedDuring,
          hits: hits.slice(0, 4),
          keys: await page.evaluate(() => window.__keys.splice(0)),
        },
      );
      await page.keyboard.press("Control+Shift+F");
    });

    await part("visible focus and focus return", async () => {
      await page.locator("footer.statusbar").click();
      const plain = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Tab");
        const f = await page.evaluate(() => {
          const a = document.activeElement;
          if (!a || a === document.body) return null;
          const s = getComputedStyle(a);
          const ring =
            (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) ||
            (s.boxShadow && s.boxShadow !== "none");
          return {
            name: (a.getAttribute("aria-label") ?? a.textContent ?? a.tagName)
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 40),
            ring,
          };
        });
        if (f && !f.ring) plain.push(f.name);
      }
      // A dialog opened from a button returns focus to that button when it closes.
      const add = page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Add", exact: true });
      await add.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog", { name: "Add Node" }).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await delay(300);
      const back1 = await add.evaluate((el) => el === document.activeElement);
      // And Instruct opened from a card with Ctrl+I.
      await revealNode(page, b0.nodes[0].title);
      const opener = await page.evaluate(
        () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName,
      );
      await page.keyboard.press("Control+I");
      await page.getByRole("dialog", { name: "Instruct" }).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await delay(300);
      const after = await page.evaluate(
        () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName,
      );
      it.check(
        "focus is visible on every Tab stop and returns to the opener after a dialog closes",
        plain.length === 0 && back1 && after === opener,
        { withoutRing: [], addReturns: true, instructReturns: opener },
        {
          withoutRing: [...new Set(plain)].slice(0, 8),
          addReturns: back1,
          instructOpener: opener,
          afterInstruct: after,
        },
      );
    });

    await part("ports at the fit zoom", async () => {
      await addNode(page, { kind: "Source", title: "Spare reader" });
      await page
        .getByRole("toolbar", { name: "Blueprint" })
        .getByRole("button", { name: "Fit" })
        .click();
      await delay(600);
      const zoom = await page.locator("output[aria-label=Zoom]").innerText();
      const hits = await page.evaluate(() =>
        [...document.querySelectorAll(".react-flow__handle")].map((h) => {
          const r = h.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            name: h.getAttribute("aria-label") ?? h.dataset.handleid,
            w: Math.round(r.width * 10) / 10,
            h: Math.round(r.height * 10) / 10,
            hit: !!top && (top === h || h.contains(top)),
          };
        }),
      );
      const resolver = b0.nodes.find((n) => n.kind === "resolver");
      const free = (await blueprint()).edges
        .filter((e) => e.to === resolver.id)
        .map((e) => e.inlet);
      const inlet = ["in0", "in1", "in2", "in3"].find((p) => !free.includes(p));
      const edges0 = (await blueprint()).edges.length;
      const from = card(page, "Spare reader", "source").getByLabel(/^Output items/);
      const to = card(page, resolver.title, resolver.kind).getByLabel(
        new RegExp("^Input " + inlet + "\\b"),
      );
      const a = await from.boundingBox();
      const z = await to.boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.mouse.down();
      await page.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 15 });
      await page.mouse.up();
      await delay(700);
      const edges1 = (await blueprint()).edges;
      const made = edges1.some((e) => e.to === resolver.id && e.inlet === inlet);
      const missed = hits.filter((h) => !h.hit);
      it.check(
        "at the fit zoom every port is hit by the pointer at its centre, and a cable can be dragged between two ports",
        missed.length === 0 && made && edges1.length === edges0 + 1,
        { missed: [], cable: "stored" },
        {
          zoom,
          ports: hits.length,
          smallest: hits.reduce((m, h) => Math.min(m, h.w, h.h), 99),
          missed: missed.slice(0, 6),
          cable: made ? "stored on " + inlet : "not stored",
        },
      );
    });
    await cdp.detach().catch(() => {});
  } finally {
    await quit(run);
  }
  return it.settle();
}
