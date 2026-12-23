// Menu helpers: open, read and run the menus of the title bar the way a keyboard user does.
import assert from "node:assert/strict";
import { delay } from "./drive.mjs";

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const menuNames = ["File", "Edit", "View", "Graph", "Run", "Help"];

export const trigger = (page, menu) => page.getByRole("menuitem", { name: menu, exact: true });
export const itemOf = (page, title) =>
  page
    .getByRole("menu")
    .getByRole("menuitem")
    .filter({ has: page.locator("span", { hasText: new RegExp("^" + escapeRe(title) + "$") }) });

/**
 * Open one menu with the keyboard: focus its title and press Enter. A menu that was just closed
 * gives the focus back to its own title a moment later, so the title is checked before Enter.
 */
export async function openMenu(page, menu) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await trigger(page, menu).focus();
    await delay(50);
    if (!(await trigger(page, menu).evaluate((el) => el === document.activeElement))) continue;
    await page.keyboard.press("Enter");
    await delay(50);
    if ((await trigger(page, menu).getAttribute("aria-expanded")) === "true") {
      await page.getByRole("menu").waitFor();
      return;
    }
    await page.keyboard.press("Escape");
    await delay(50);
  }
  assert.fail("the " + menu + " menu did not open");
}

/**
 * The accessible name and description of every item of the open menu, as the browser computes
 * them for assistive technology (the accessibility tree), in the order of the menu.
 */
async function accessibleItems(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Accessibility.enable");
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const inMenu = (node) => {
      for (let up = byId.get(node.parentId); up; up = byId.get(up.parentId))
        if (up.role?.value === "menu") return true;
      return false;
    };
    return nodes
      .filter((n) => !n.ignored && n.role?.value === "menuitem" && inMenu(n))
      .map((n) => ({ name: n.name?.value ?? "", description: n.description?.value ?? "" }));
  } finally {
    await cdp.detach();
  }
}

/**
 * What each item of the open menu says: title, key, whether it is on, and its reason. The reason is
 * the item's accessible description from the accessibility tree, not its tooltip.
 */
export async function readMenu(page) {
  const dom = await page
    .getByRole("menu")
    .getByRole("menuitem")
    .evaluateAll((els) =>
      els.map((el) => ({
        title: el.querySelector("span")?.textContent ?? "",
        key: el.querySelector("kbd")?.textContent ?? "",
        enabled: el.getAttribute("aria-disabled") !== "true" && !el.hasAttribute("data-disabled"),
      })),
    );
  const tree = await accessibleItems(page);
  assert.equal(tree.length, dom.length, "every item of the menu is in the accessibility tree");
  return dom.map((item, i) => {
    assert.ok(
      tree[i].name.startsWith(item.title),
      "the accessible name of " + item.title + " starts with its title: " + tree[i].name,
    );
    return { ...item, name: tree[i].name, reason: tree[i].description };
  });
}

/** Choose the focused item with Enter and say whether the menu is still open. */
export async function chooseFocused(page) {
  await page.keyboard.press("Enter");
  await delay(150);
  return (await page.getByRole("menu").count()) > 0;
}

const focusedTitle = (page) =>
  page.evaluate(() => document.activeElement?.querySelector?.("span")?.textContent ?? null);

/** Walk the open menu with ArrowDown. Resolves the titles in the order the focus visited them. */
export async function walkMenu(page, count) {
  const visited = [await focusedTitle(page)];
  for (let i = 1; i < count; i += 1) {
    await page.keyboard.press("ArrowDown");
    await delay(50);
    visited.push(await focusedTitle(page));
  }
  return visited;
}

/** Run one command from its menu, by keyboard only. */
export async function runFromMenu(page, menu, title, { closesWindow = false } = {}) {
  await openMenu(page, menu);
  for (let i = 0; i < 20 && (await focusedTitle(page)) !== title; i += 1) {
    await page.keyboard.press("ArrowDown");
    await delay(50);
  }
  assert.equal(
    await focusedTitle(page),
    title,
    title + " is not reachable in the " + menu + " menu",
  );
  // Closing the window ends the page in the middle of the key press.
  await page.keyboard.press("Enter").catch((error) => {
    if (!closesWindow) throw error;
  });
  if (!closesWindow) await page.getByRole("menu").waitFor({ state: "detached" });
}
