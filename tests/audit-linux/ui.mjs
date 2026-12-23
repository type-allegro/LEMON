// Window helpers of the Linux audit: everything a person does with the mouse and the keyboard,
// found by role and accessible name. Truth is read back through window.lemon.call (lib.mjs).
import { delay, must } from "./lib.mjs";

export async function menu(page, top, item) {
  await page.getByRole("menubar").getByRole("menuitem", { name: top, exact: true }).click();
  const entry = page
    .getByRole("menu")
    .getByRole("menuitem", { name: new RegExp("^" + item) })
    .first();
  await entry.click();
}

export const canvas = (page) => page.getByRole("application", { name: "Blueprint" });
export const node = (page, title) =>
  canvas(page).getByRole("group", { name: new RegExp("^" + escapeRe(title) + ",") });
export const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** New Project dialog: returns the new project's ID. */
export async function newProject(page, { template = "Blank", name, goal }) {
  await menu(page, "File", "New Project");
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog.getByRole("combobox", { name: "Template" }).selectOption({ label: template });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Goal" }).fill(goal);
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "hidden" });
  await delay(500);
  const { projects } = await must(page, "project.list");
  const found = projects.filter((p) => p.name === name);
  if (found.length !== 1) throw new Error("expected one project named " + name);
  return found[0].id;
}

export async function openProject(page, name) {
  await menu(page, "File", "Open Project");
  const dialog = page.getByRole("dialog", { name: "Open Project" });
  await dialog.getByRole("combobox", { name: "Find a project" }).fill(name);
  await dialog.getByRole("option", { name }).first().click();
  await dialog.waitFor({ state: "hidden" });
  await delay(500);
}

export async function addNode(page, kind, title, detail = "") {
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Add" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add Node" });
  await dialog.getByRole("combobox", { name: "Kind" }).selectOption({ label: kind });
  await dialog.getByRole("textbox", { name: "Title" }).fill(title);
  await dialog.getByRole("textbox", { name: "Detail" }).fill(detail);
  await dialog.getByRole("button", { name: "Add" }).click();
  await dialog.waitFor({ state: "hidden" });
  await delay(300);
}

export async function sidePanel(page, tab) {
  const side = page.getByRole("region", { name: "Side panel" });
  if (!(await side.count())) {
    await page.getByRole("button", { name: "Toggle Right Panel" }).click();
    await side.waitFor();
  }
  if (tab) await side.getByRole("tab", { name: new RegExp("^" + tab) }).click();
  return side;
}

export async function bottomPanel(page, tab) {
  const bottom = page.getByRole("region", { name: "Bottom panel" });
  if (!(await bottom.count())) {
    await page.getByRole("button", { name: "Toggle Bottom Panel" }).click();
    await bottom.waitFor();
  }
  if (tab) await bottom.getByRole("tab", { name: new RegExp("^" + tab) }).click();
  return bottom;
}

export async function selectNode(page, title) {
  // Through the command field, which reveals and selects a card even when another card covers it.
  await menu(page, "View", "Command Field");
  const field = page.getByRole("dialog", { name: "Command Field" });
  await field.getByRole("combobox").fill(title);
  await field
    .getByRole("option", { name: new RegExp("^" + escapeRe(title)) })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  await field.waitFor({ state: "hidden" });
  await delay(250);
}

/** Instruct dialog: returns what it said it would do, and applies when it can. */
export async function instruct(page, text, { apply = true } = {}) {
  await menu(page, "Edit", "Instruct");
  const dialog = page.getByRole("dialog", { name: "Instruct" });
  await dialog.getByRole("textbox", { name: "Instruction" }).fill(text);
  await delay(300);
  const said = (await dialog.locator("p").allInnerTexts()).join(" ");
  const button = dialog.getByRole("button", { name: "Apply" });
  const enabled = await button.isEnabled();
  if (apply && enabled) await button.click();
  else await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "hidden" });
  await delay(400);
  return { said, enabled };
}

/** Impact: suggest a correction, preview it. */
export async function previewSuggestion(page) {
  const bottom = await bottomPanel(page, "Impact");
  await bottom.getByRole("button", { name: "Suggest a correction" }).click();
  await bottom.getByRole("button", { name: "Preview" }).click();
  await delay(600);
  return bottom;
}

/**
 * Run > Dispatch Run with the given assignees. leaveOut lists record IDs whose "Leave out" box is
 * checked first. Returns, per role, the SHA-256 and the body text the dialog showed.
 */
export async function dispatch(
  page,
  { impl = "Local stand-in", reg = "Local stand-in", leaveOut = [], preview = true } = {},
) {
  if (preview) await previewSuggestion(page);
  await menu(page, "Run", "Dispatch Run");
  const dialog = page.getByRole("dialog", { name: "Dispatch Run" });
  await dialog
    .getByRole("group", { name: "Implementation" })
    .getByRole("combobox", { name: "Assignee" })
    .selectOption({ label: impl });
  await dialog
    .getByRole("group", { name: "Regression" })
    .getByRole("combobox", { name: "Assignee" })
    .selectOption({ label: reg });
  await delay(400);
  const notes = dialog.getByRole("list", { name: "Notes to leave out" });
  const shownLeftOut = [];
  for (const id of leaveOut) {
    const box = notes.getByRole("checkbox", { name: "Leave out " + id, exact: true });
    // The box shows what both packets do, so it turns on once the host built them again.
    await box.click();
    for (let i = 0; i < 50 && !(await box.isChecked()); i++) await delay(100);
    shownLeftOut.push(id + ":" + (await box.isChecked()));
  }
  // Wait until the packets shown are those of the choice made.
  await delay(600);
  const shown = { bodies: {}, left: {}, boxes: shownLeftOut };
  for (const role of ["Implementation", "Regression"]) {
    const region = dialog.getByRole("region", { name: role + " packet" });
    shown[role] = (await region.getByRole("status", { name: "Packet SHA-256" }).innerText()).trim();
    shown.bodies[role] = await region
      .getByLabel(role + " packet body")
      .evaluate((e) => e.textContent);
    const left = region.getByRole("list", { name: "Left out record IDs" });
    shown.left[role] = (await left.count()) ? await left.innerText() : "";
  }
  await dialog.getByRole("button", { name: "Start" }).click();
  await delay(400);
  const confirm = dialog.getByRole("group", { name: "Confirm destination" });
  if (await confirm.count()) await confirm.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });
  await delay(300);
  return shown;
}

/** Sessions: select the project's newest run (by run.list); returns its card and ID. */
export async function selectRun(page, project) {
  const { runs } = await must(page, "run.list", { project });
  const newest = [...runs].sort((a, b) => b.createdAt - a.createdAt)[0];
  const side = await sidePanel(page, "Sessions");
  const article = side.getByRole("article", { name: "Selected run" });
  const buttons = side.getByRole("list", { name: "Runs" }).getByRole("button");
  for (let i = 0; i < (await buttons.count()); i++) {
    await buttons.nth(i).click();
    await delay(200);
    if ((await article.innerText()).includes(newest.id)) return { article, id: newest.id };
  }
  throw new Error("the newest run " + newest.id + " is not in the Sessions list");
}

/** Confirm whatever dialog a run action opened (Retry, Assign, Recheck, Reject). */
export async function finishRunDialog(page, button) {
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByRole("contentinfo").getByRole("button", { name: button }).click();
  await delay(400);
  const confirm = dialog.getByRole("group", { name: "Confirm destination" });
  if (await confirm.count().catch(() => 0))
    await confirm.getByRole("button", { name: "Confirm" }).click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });
}

export async function fit(page) {
  await page
    .getByRole("toolbar", { name: "Blueprint" })
    .getByRole("button", { name: "Fit" })
    .click();
  await delay(500);
}

export async function resize(run, width, height) {
  await run.app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.unmaximize();
      win.setContentSize(w, h);
    },
    [width, height],
  );
  await delay(800);
}

/**
 * Text that is cut without an ellipsis, cut with an ellipsis but no tooltip, wrapped labels,
 * text outside the window and overlapping controls. Text inside the canvas and in code views,
 * and rows scrolled out of their list, are left out.
 */
export function layoutProblems() {
  const vw = innerWidth;
  const vh = innerHeight;
  const shown = (e) => {
    const cs = getComputedStyle(e);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0)
      return false;
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const scrolledAway = (e) => {
    const er = e.getBoundingClientRect();
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      const pc = getComputedStyle(p);
      if (/auto|scroll|hidden|clip/.test(pc.overflowX + pc.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (er.bottom <= pr.top + 1 || er.top >= pr.bottom - 1) return true;
        if (er.right <= pr.left + 1 || er.left >= pr.right - 1) return true;
        if (er.bottom > pr.bottom + 1 || er.top < pr.top - 1) return true;
      }
    }
    return false;
  };
  const skip = (e) => Boolean(e.closest(".react-flow__viewport, .react-flow__renderer, pre, code"));
  const name = (e) =>
    (e.getAttribute("aria-label") || e.innerText || e.tagName).replace(/\s+/g, " ").slice(0, 50);
  const out = { cut: [], noTooltip: [], wrapped: [], outside: [], overlap: [] };
  const controls = [];
  for (const e of document.querySelectorAll("body *")) {
    if (!shown(e) || skip(e) || scrolledAway(e)) continue;
    const cs = getComputedStyle(e);
    const texts = [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    const r = e.getBoundingClientRect();
    if (texts.length && !["INPUT", "TEXTAREA", "SELECT", "OPTION"].includes(e.tagName)) {
      if (e.scrollWidth > e.clientWidth + 1 && !/auto|scroll/.test(cs.overflowX)) {
        if (cs.textOverflow === "ellipsis") {
          let tip = false;
          for (let t = e, k = 0; t && k < 4; t = t.parentElement, k++)
            if (t.getAttribute("title")) tip = true;
          if (!tip) out.noTooltip.push(name(e));
        } else if (cs.overflowX !== "visible") out.cut.push(name(e));
      }
      if (e.matches("button, [role=tab], [role=menuitem], footer *, header *, [role=toolbar] *")) {
        const range = document.createRange();
        range.selectNodeContents(texts[0]);
        const lines = new Set(
          [...range.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top)),
        );
        if (lines.size > 1) out.wrapped.push(name(e));
      }
      if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1) out.outside.push(name(e));
    }
    if (
      e.matches("button, [role=tab], [role=menuitem], input, select, textarea") &&
      !e.closest(".react-flow")
    ) {
      controls.push([e, r]);
    }
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const [a, ra] = controls[i];
      const [b, rb] = controls[j];
      if (a.contains(b) || b.contains(a)) continue;
      const ox = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const oy = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (ox > 2 && oy > 2) out.overlap.push(name(a) + " / " + name(b));
    }
  }
  for (const key of Object.keys(out)) out[key] = [...new Set(out[key])];
  return out;
}
