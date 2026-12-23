// Helpers for the product flow tests. They drive the real window the way a person would, by
// role and accessible name, and read the truth back from the host through window.lemon.call.
// Only reads go through the bridge. Every write in a test is made with the keyboard or the pointer,
// except the one write test 6 makes on purpose behind the interface's back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dispose, hostProcesses, launch, makeBox, repoRoot, result, waitFor } from "../app.mjs";

export { call, result, waitFor } from "../app.mjs";

/** The sample file the numbers of tests 1 and 2 are read from. */
export const frameLab = JSON.parse(
  readFileSync(join(repoRoot, "samples", "frame-lab.json"), "utf8"),
);

/** What the window must show for one side of the sample: originals, photos, collisions and passes. */
export function numbers(side) {
  return {
    originals: frameLab.inputs.length,
    photos: side.photos,
    collisions: side.collisions,
    passed: side.passed.filter(Boolean).length,
    total: side.passed.length,
  };
}

/**
 * Run a test body against a fresh app in a fresh data folder. A console error or a page error
 * during the body fails the test. Whatever the body leaves running is stopped afterwards.
 */
export async function withProduct(body) {
  const box = makeBox();
  let running;
  try {
    running = await launch(box);
    const { page } = running;
    page.setDefaultTimeout(10000);
    const problems = [];
    page.on("pageerror", (error) => problems.push("page error: " + error.message));
    page.on("console", (message) => {
      if (message.type() === "error") problems.push("console error: " + message.text());
    });
    const value = await body({ ...running, problems });
    assert.deepEqual(problems, [], "the window reported errors");
    // Quitting the window must stop the host and its bridge: no process is left behind.
    await running.close();
    running = null;
    await waitFor(
      () => hostProcesses(box, "serve").length + hostProcesses(box, "client").length === 0,
      "the host and its bridge to stop",
    );
    return value;
  } finally {
    if (running) await running.close();
    await dispose(box);
  }
}

// ----- Reading the truth from the host -----

export async function projects(page) {
  return (await result(page, "project.list")).projects;
}
/** The only project of the host. */
export async function onlyProject(page) {
  const list = await projects(page);
  assert.equal(list.length, 1, "one project on the host");
  return list[0].id;
}
export const state = (page, project) => result(page, "project.open", { project });
export const exported = async (page, project) =>
  (await result(page, "project.export", { project })).json;
export const history = async (page, project, limit = 500) =>
  (await result(page, "project.history", { project, limit })).changes;
export const nodeByTitle = (blueprint, title) => {
  const found = blueprint.nodes.filter((n) => n.title === title);
  assert.equal(found.length, 1, "one node titled " + title);
  return found[0];
};
export const nodeOfKind = (blueprint, kind) => {
  const found = blueprint.nodes.filter((n) => n.kind === kind);
  assert.ok(found.length >= 1, "a " + kind + " node");
  return found;
};
/** The newest record at an address that nothing supersedes. */
export function activeRecord(blueprint, node, field) {
  const replaced = new Set(blueprint.records.map((r) => r.supersedes).filter(Boolean));
  return blueprint.records.findLast(
    (r) => r.node === node && r.field === field && !replaced.has(r.id),
  );
}

// ----- The window -----

export const inspector = (page) =>
  page.getByRole("region", { name: "Side panel" }).getByRole("tabpanel");

export async function createProject(page, { template, name = "", goal = "" }) {
  const empty = page.getByRole("main").getByRole("button", { name: "New Project" });
  if (await empty.count()) await empty.click();
  else await page.keyboard.press("Control+N");
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog.waitFor();
  await dialog.getByLabel("Template").selectOption({ label: template });
  if (name) await dialog.getByLabel("Name").fill(name);
  if (goal) await dialog.getByLabel("Goal").fill(goal);
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("application", { name: "Blueprint" }).waitFor();
  await waitFor(async () => (await projects(page)).length === 1, "the project on the host");
  return onlyProject(page);
}

/** The window shows this revision of the project: its title bar and canvas follow the host. */
export async function showsRevision(page, project, revision) {
  await waitFor(
    async () => (await state(page, project)).blueprint.revision === revision,
    "host revision " + revision,
  );
}

export const rightTab = async (page, name) => {
  const tab = page.getByRole("tab", { name: new RegExp("^" + name) });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
};
export const bottomTab = rightTab;

/** Select a node by its title in the node list of the sidebar, then show the Inspector. */
export async function select(page, title) {
  await page
    .getByRole("list", { name: "Nodes", exact: true })
    .getByRole("button", { name: title, exact: true })
    .click();
  await rightTab(page, "Inspector");
  await inspector(page).getByRole("heading", { name: title, level: 3 }).waitFor();
}

/** Add a node with the Graph menu and the Add Node dialog. */
export async function addNode(page, kind, title, detail = "") {
  await page.getByRole("menuitem", { name: "Graph", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add " + kind }).click();
  const dialog = page.getByRole("dialog", { name: "Add Node" });
  await dialog.waitFor();
  await dialog.getByLabel("Title").fill(title);
  if (detail) await dialog.getByLabel("Detail").fill(detail);
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await inspector(page).getByRole("heading", { name: title, level: 3 }).waitFor();
}

/** Add an item to the selected source with the Inspector. */
export async function addItem(
  page,
  { id, bucket, key, variant },
  labels = { bucket: "Source", key: "Key", variant: "Variant" },
) {
  const items = inspector(page).getByRole("region", { name: "Items" });
  await items.getByRole("button", { name: "Add item" }).click();
  const form = items.getByRole("form", { name: "Add item" });
  if (id) await form.getByLabel("ID (optional)").fill(id);
  await form.getByLabel(labels.bucket, { exact: true }).fill(bucket);
  await form.getByLabel(labels.key, { exact: true }).fill(key);
  await form.getByLabel(labels.variant, { exact: true }).fill(variant);
  await form.getByRole("button", { name: "Save item" }).click();
  await form.waitFor({ state: "detached" });
}

/** Connect an output port of the selected node to a free port of another node. */
export async function connect(page, port, target) {
  const row = inspector(page).getByRole("listitem", { name: "Port " + port, exact: true });
  await row.getByLabel("Connect " + port + " to").selectOption({ label: target });
  await row.getByRole("button", { name: "Connect " + port, exact: true }).click();
  await row
    .getByRole("button", { name: /^Disconnect / })
    .first()
    .waitFor();
}

/** Add a field (value, kind, reason) to the selected node with the Inspector. */
export async function addField(page, { field, value, kind, reason }) {
  const fields = inspector(page).getByRole("region", { name: "Fields" });
  await fields.getByRole("button", { name: "Add field" }).click();
  const form = fields.getByRole("form", { name: "Add field" });
  await form.getByLabel("Field name").fill(field);
  await form.getByLabel("Value").fill(value);
  await form.getByLabel("Kind").selectOption({ label: kind });
  await form.getByLabel("Reason").fill(reason);
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
}

/** Set a field again with the Inspector's Set value form. */
export async function setField(page, field, value, reason = "") {
  const row = inspector(page).getByRole("listitem", { name: "Field " + field, exact: true });
  await row.getByRole("button", { name: "Set value" }).click();
  const form = row.getByRole("form", { name: "Set value of " + field });
  await form.getByLabel("Value").fill(value);
  await form.getByLabel("Reason").fill(reason);
  await form.getByRole("button", { name: "Save" }).click();
  await form.waitFor({ state: "detached" });
}

/** Add a case in the Tests panel. */
export async function addCase(page, { title, assertion, resolver, inputs, expected }) {
  await bottomTab(page, "Tests");
  await page.getByRole("button", { name: "Add case" }).click();
  const form = page.getByRole("form", { name: "Add case" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Assertion").selectOption({ label: assertion });
  await form.getByLabel("Resolver").selectOption({ label: resolver });
  for (const input of inputs)
    await form.getByRole("checkbox", { name: new RegExp("^" + input) }).check();
  await form.getByLabel("Expected").fill(expected);
  await form.getByRole("button", { name: "Save case" }).click();
  await form.waitFor({ state: "detached" });
}

/** The numbers the window shows, read from its own words: the status bar and the Tests tab. */
export async function shown(page) {
  // The counts are plain text with a tooltip only: they have no role or name of their own.
  const status = await page.getByRole("contentinfo").innerText();
  const tests = await page.getByRole("tab", { name: /^Tests/ }).innerText();
  const [, passed, total] = /(\d+)\/(\d+)/.exec(tests) ?? [];
  return {
    failed: Number(/(\d+) failed/.exec(status)?.[1]),
    passedStatus: Number(/(\d+) passed/.exec(status)?.[1]),
    passed: Number(passed),
    total: Number(total),
  };
}

/**
 * The numbers the canvas shows for the focused resolver, in the words of its own labels: the
 * gallery card ("5 files", "3 photos"), the check card ("1 collision") and the passed checks of the
 * status bar and the Tests tab. Everything is read from the window, nothing from the host.
 */
export async function windowNumbers(page, labels) {
  const gallery = await page
    .getByRole("group", { name: /, gallery$/ })
    .first()
    .innerText();
  const check = await page
    .getByRole("group", { name: /, check$/ })
    .first()
    .innerText();
  const count = (text, word) => {
    const found = new RegExp("(\\d+)\\s+" + word + "\\b").exec(text);
    return found ? Number(found[1]) : null;
  };
  const checks = await shown(page);
  return {
    originals: count(gallery, labels.originals),
    photos: count(gallery, labels.groups),
    collisions: count(check, "collisions?"),
    passed: checks.passed,
    total: checks.total,
    passedStatus: checks.passedStatus,
    failedStatus: checks.failed,
  };
}
/** Wait until the window shows these numbers (the status bar must agree with the Tests tab). */
export async function expectNumbers(page, labels, expected, what) {
  let seen;
  try {
    await waitFor(async () => {
      seen = await windowNumbers(page, labels);
      return (
        seen.originals === expected.originals &&
        seen.photos === expected.photos &&
        seen.collisions === expected.collisions &&
        seen.passed === expected.passed &&
        seen.total === expected.total &&
        seen.passedStatus === expected.passed &&
        seen.failedStatus === expected.total - expected.passed
      );
    }, what);
  } catch (error) {
    throw new Error(
      error.message +
        ": the window showed " +
        JSON.stringify(seen) +
        ", wanted " +
        JSON.stringify(expected),
    );
  }
}

/** Press a chord with the focus on the page body, as a person does after clicking away from a field. */
export async function chord(page, keys) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press(keys);
}

/** Suggest a correction, preview it and confirm it, all in the Impact panel. */
export async function correct(page) {
  await bottomTab(page, "Impact");
  await page.getByRole("button", { name: "Suggest a correction" }).click();
  await page.getByRole("form", { name: "Proposed correction" }).waitFor();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page
    .getByRole("region", { name: "Preview" })
    .getByText("Preview. Nothing has changed.")
    .waitFor();
  await page.getByRole("button", { name: "Confirm this value" }).click();
  await page.getByText("The host recorded your confirmed value.").waitFor();
}

/** Rename the selected node's title in the Inspector: type, then Enter. */
export async function rename(page, from, to) {
  await select(page, from);
  const title = inspector(page).getByRole("textbox", { name: "Title", exact: true });
  await title.fill(to);
  await title.press("Enter");
  await page
    .getByRole("list", { name: "Nodes", exact: true })
    .getByRole("button", { name: to, exact: true })
    .waitFor();
}

/** A node card on the canvas, found by its accessible name "<title>, <kind>". */
export const card = (page, title, kind) =>
  page.getByRole("group", { name: title + ", " + kind, exact: true });

/** Choose the node in the list so the canvas brings its card into view, then wait until it stands still. */
async function bringIntoView(page, title, kind) {
  await select(page, title);
  const heading = card(page, title, kind).locator("strong");
  let last = await heading.boundingBox();
  await waitFor(
    async () => {
      const next = await heading.boundingBox();
      const still = next && last && next.x === last.x && next.y === last.y;
      last = next;
      return still;
    },
    "the card " + title + " to stand still",
  );
  return last;
}

/** Drag a card by its header with the pointer. */
export async function drag(page, title, kind, dx, dy) {
  const header = await bringIntoView(page, title, kind);
  const x = header.x + header.width / 2;
  const y = header.y + header.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

/** Fold a card with the button in its header. */
export async function fold(page, title, kind) {
  await bringIntoView(page, title, kind);
  await card(page, title, kind)
    .getByRole("button", { name: "Fold " + title, exact: true })
    .click();
}

/** Say a change in words: Ctrl+I, type the instruction, read what it will do, then Apply. */
export async function instruct(page, text) {
  await chord(page, "Control+I");
  const dialog = page.getByRole("dialog", { name: "Instruct" });
  await dialog.waitFor();
  await dialog.getByRole("textbox", { name: "Instruction" }).fill(text);
  await dialog.getByText("Will do").waitFor();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await dialog.waitFor({ state: "detached" });
}
