// Window steps a person takes, by role and accessible name.
import { delay } from "./lib.mjs";

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Choose a menu item: File, Edit, View, Graph, Run, Help. */
export async function menu(page, top, item) {
  await page.getByRole("menuitem", { name: top, exact: true }).click();
  const entry = page.getByRole("menuitem", { name: new RegExp("^" + escape(item)) });
  await entry.first().waitFor({ timeout: 5000 });
  await entry.first().click();
}

/** New Project dialog from the sidebar button. Resolves once the project is open. */
export async function newProject(page, { template = "Blank", name, goal = "" }) {
  await page
    .getByRole("complementary", { name: "Project" })
    .getByRole("button", { name: "New Project" })
    .click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByLabel("Template").selectOption({ label: template });
  await dialog.getByLabel("Name").fill(name);
  if (goal) await dialog.getByLabel("Goal").fill(goal);
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached", timeout: 15000 });
  await waitTitle(page, name);
}
export async function waitTitle(page, name) {
  await page
    .getByRole("button", { name: name + " / LEMON, Command Field", exact: true })
    .waitFor({ timeout: 15000 });
}

/** Open a project from the sidebar list. */
export async function openProject(page, name) {
  await page
    .getByRole("list", { name: "Projects" })
    .getByRole("button", { name, exact: true })
    .click();
  await waitTitle(page, name);
}

/** The card of a node on the canvas. */
export const card = (page, title, kind) =>
  page.getByRole("group", { name: title + ", " + kind, exact: true });

/** Select a card with the pointer on its title. */
export async function selectCard(page, title, kind, { shift = false } = {}) {
  const heading = card(page, title, kind).locator(".bc-heading strong");
  await heading.click({ modifiers: shift ? ["Shift"] : [] });
}

/** The right panel tab panel of a given tab. */
export async function rightTab(page, name) {
  const panel = page.getByRole("region", { name: "Side panel" });
  if (!(await panel.count()))
    await page.getByRole("button", { name: "Toggle Right Panel" }).click();
  await page
    .getByRole("region", { name: "Side panel" })
    .getByRole("tab", { name: new RegExp("^" + escape(name)) })
    .click();
  return page.getByRole("tabpanel", { name: new RegExp("^" + escape(name)) });
}
export async function bottomTab(page, name) {
  const panel = page.getByRole("region", { name: "Bottom panel" });
  if (!(await panel.count()))
    await page.getByRole("button", { name: "Toggle Bottom Panel" }).click();
  await page
    .getByRole("region", { name: "Bottom panel" })
    .getByRole("tab", { name: new RegExp("^" + escape(name)) })
    .click();
  return page.getByRole("tabpanel", { name: new RegExp("^" + escape(name)) });
}

/** Rename the node shown in the Inspector through its Title field. */
export async function renameInInspector(page, title) {
  const inspector = await rightTab(page, "Inspector");
  const field = inspector.getByRole("textbox", { name: "Title" });
  await field.fill(title);
  await field.press("Enter");
}

/** Add a node with the toolbar's Add button. */
export async function addNode(page, { kind, title, detail = "" }) {
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Add" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add Node" });
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByLabel("Kind").selectOption({ label: kind });
  await dialog.getByLabel("Title").fill(title);
  if (detail) await dialog.getByLabel("Detail").fill(detail);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.waitFor({ state: "detached", timeout: 15000 });
}

/** Type an instruction in the Instruct dialog and apply it. Resolves the dialog's words. */
export async function instruct(page, text) {
  await page.keyboard.press("Control+I");
  const dialog = page.getByRole("dialog", { name: "Instruct" });
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByRole("textbox", { name: "Instruction" }).fill(text);
  await delay(150);
  const words = (await dialog.locator(".instruct-result").innerText()).trim();
  const apply = dialog.getByRole("button", { name: "Apply" });
  if (await apply.isDisabled()) {
    await dialog.getByRole("button", { name: "Cancel" }).click();
    return { applied: false, words };
  }
  await apply.click();
  await dialog.waitFor({ state: "detached", timeout: 15000 });
  return { applied: true, words };
}

/** The status bar numbers. */
export async function statusCounts(page) {
  const text = await page.locator("footer.statusbar").innerText();
  const num = (re) => Number(re.exec(text)?.[1] ?? NaN);
  return {
    text,
    failed: num(/(\d+) failed/),
    passed: num(/(\d+) passed/),
    assumptions: num(/(\d+) assumptions?/),
  };
}

/** The tooltip or description that says why a control is off. */
export async function whyOff(locator) {
  return locator.evaluate((el) => {
    const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    const described = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    return {
      disabled:
        el.hasAttribute("disabled") ||
        el.getAttribute("aria-disabled") === "true" ||
        el.hasAttribute("data-disabled"),
      title: el.getAttribute("title"),
      description: described || el.getAttribute("aria-description"),
    };
  });
}

/** Select a node from the sidebar's Nodes list, as a person does when a card is covered. */
export async function revealNode(page, title) {
  const nodes = page.getByRole("list", { name: "Nodes" });
  if (!(await nodes.isVisible().catch(() => false))) {
    // The left panel is hidden or shows Search: the rail's Project button brings the list back.
    await page
      .getByRole("navigation", { name: "Activity" })
      .getByRole("button", { name: "Project" })
      .click();
    await nodes.waitFor({ timeout: 5000 });
  }
  await page
    .getByRole("list", { name: "Nodes" })
    .getByRole("button", { name: title, exact: true })
    .click();
}

/**
 * The cards on the canvas and the pairs of them whose boxes overlap by more than one pixel each
 * way, with the overlapping area in pixels: { cards, pairs }. A card is a node of the canvas,
 * the element `card()` finds by its name "<title>, <kind>". The canvas itself is a named group
 * too and holds every card, so it is not one. With probe, the first card is drawn over the
 * second for this one measurement (a CSS translate, nothing stored) and put back: the pairs then
 * show that the measurement sees a card that lies on another.
 */
export async function overlaps(page, { probe = false } = {}) {
  return page.evaluate((probe) => {
    const elements = [...document.querySelectorAll(".react-flow__node[role=group][aria-label]")];
    let moved = null;
    if (probe && elements.length >= 2) {
      const [a, b] = elements;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      // The translate is in the canvas's own units: divide the screen distance by the zoom.
      const zoom = ra.width / (a.offsetWidth || ra.width);
      moved = { element: a, was: a.style.translate };
      a.style.translate = `${(rb.left - ra.left + 12) / zoom}px ${(rb.top - ra.top + 12) / zoom}px`;
    }
    const cards = elements.map((e) => ({
      name: e.getAttribute("aria-label"),
      r: e.getBoundingClientRect(),
    }));
    if (moved) moved.element.style.translate = moved.was;
    const pairs = [];
    for (let i = 0; i < cards.length; i++)
      for (let j = i + 1; j < cards.length; j++) {
        const a = cards[i].r;
        const b = cards[j].r;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1)
          pairs.push({ a: cards[i].name, b: cards[j].name, area: Math.round(w * h) });
      }
    return { cards: cards.length, pairs };
  }, probe);
}

/** A point on a card that the pointer really reaches (not covered, not a port or a button). */
export async function grabPoint(page, title, kind) {
  return card(page, title, kind).evaluate((el) => {
    const r = el.getBoundingClientRect();
    for (let fy = 0.15; fy < 1; fy += 0.1)
      for (let fx = 0.2; fx < 1; fx += 0.1) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (!hit || !el.contains(hit)) continue;
        if (hit.closest("button, input, select, textarea, .react-flow__handle")) continue;
        return { x, y };
      }
    return null;
  });
}

/** Drag a card by a point the pointer reaches, as a person does with the mouse. */
export async function dragCard(page, title, kind, dx, dy) {
  const at = await grabPoint(page, title, kind);
  if (!at) throw new Error("No visible part of the card " + title + " to grab.");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 10 });
  await page.mouse.up();
}
