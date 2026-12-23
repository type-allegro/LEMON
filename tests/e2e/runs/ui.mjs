// Helpers for the runs app tests. They drive the real window the way a person would, by role and
// accessible name, and read the truth back from the host through window.lemon.call. The bridge is
// used to read. The only writes made through it are the ones a test names on purpose.
//
// Safety first: every app start of these tests sets LEMON_EXTERNAL_PROVIDERS=off (the host
// inherits it) and proves the value in the Electron main process before anything is dispatched.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  call,
  dispose,
  findProcesses,
  hostProcesses,
  launch,
  makeBox,
  processTable,
  result,
  waitFor,
} from "../app.mjs";
import { bottomTab, rightTab } from "../product/ui.mjs";

export { call, result, waitFor, hostProcesses, findProcesses };
export {
  activeRecord,
  bottomTab,
  card,
  createProject,
  drag,
  exported,
  fold,
  history,
  inspector,
  nodeByTitle,
  nodeOfKind,
  onlyProject,
  rightTab,
  select,
  setField,
  shown,
  state,
} from "../product/ui.mjs";

export const budget = 65536;

/** What every test of this file sets in the environment of the app. The host inherits it. */
export function appEnv(hold) {
  return { LEMON_EXTERNAL_PROVIDERS: "off", LEMON_STAND_IN_HOLD_MS: String(hold) };
}

/**
 * Prove that external providers are off. The Electron main process must say "off". On Linux the
 * host process of the data folder is read as well. Nothing is dispatched before this has passed.
 */
async function proveOff(running, hold) {
  const seen = await running.app.evaluate(() => process.env.LEMON_EXTERNAL_PROVIDERS);
  assert.equal(seen, "off", "LEMON_EXTERNAL_PROVIDERS must be off before a run is dispatched");
  const wait = await running.app.evaluate(() => process.env.LEMON_STAND_IN_HOLD_MS);
  assert.equal(wait, String(hold), "the stand-in hold the app was started with");
  if (process.platform === "linux") {
    for (const { pid } of hostProcesses(running.box, "serve")) {
      let environ;
      try {
        environ = readFileSync("/proc/" + pid + "/environ", "utf8").split("\0");
      } catch {
        continue; // Not readable: the main process check above stands.
      }
      assert.ok(
        environ.includes("LEMON_EXTERNAL_PROVIDERS=off"),
        "the host process runs with external providers off",
      );
    }
  }
}

/**
 * One app start of a test: the page with its error watch, and the proof that nothing external can
 * be called. "safe" turns true only after the proof.
 */
async function start(box, hold, problems) {
  const running = await launch(box, { env: appEnv(hold) });
  const { page } = running;
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => problems.push("page error: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push("console error: " + message.text());
  });
  const session = { ...running, hold, safe: false, problems };
  try {
    await proveOff(session, hold);
  } catch (error) {
    await running.close();
    throw error;
  }
  session.safe = true;
  return session;
}

/**
 * Run a test body against a fresh app in a fresh data folder. The body gets the session and a
 * "reopen" that quits the app through the normal path and starts it again on the same folder.
 * A console error or a page error fails the test. Nothing is left running afterwards.
 */
export async function withRuns(body, { hold = 1500 } = {}) {
  const box = makeBox();
  const problems = [];
  let session;
  let value;
  try {
    session = await start(box, hold, problems);
    const reopen = async (awayMs = 0) => {
      await session.close();
      if (awayMs) await delay(awayMs);
      session = await start(box, hold, problems);
      return session;
    };
    value = await body(session, { box, problems, reopen });
    assert.deepEqual(problems, [], "the window reported errors");
  } finally {
    if (session) await session.close();
    await dispose(box);
  }
  await assertNothingLeft(box);
  return value;
}
/** After a test: no host, bridge or stand-in of its data folder is left. */
export async function assertNothingLeft(box) {
  await waitFor(
    () => leftovers(box).length === 0,
    "the processes of the test to be gone",
    8000,
  ).catch(() => assert.deepEqual(leftovers(box), [], "processes left behind"));
}

// ----- Reading the truth from the host -----

export const runList = async (page, project) => (await result(page, "run.list", { project })).runs;
export const showRun = (page, project, run) => result(page, "run.show", { project, run });
/** Every event of a run, in order. They have no gap in their numbers. */
export async function runEvents(page, project, run) {
  const all = await result(page, "run.events", { project, run, after: 0, limit: 1000 });
  assert.equal(all.more, false);
  all.events.forEach((e, i) => assert.equal(e.seq, i + 1, "event numbers have no gap"));
  assert.equal(all.last, all.events.length);
  return all.events;
}
export const frozenPacket = async (page, project, run, task, attempt) =>
  (await result(page, "run.packet", { project, run, task, attempt })).packet;
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
export async function gone(pids, what = "the processes") {
  await waitFor(() => !pids.some(alive), what + " to be gone " + pids.join(", "), 8000);
}

/** Wait until the host says the run (by run.show) satisfies the test. Returns the view. */
export async function until(page, project, run, done, what, ms = 30000) {
  let view;
  await waitFor(
    async () => {
      view = await showRun(page, project, run);
      return done(view);
    },
    what,
    ms,
  );
  return view;
}
export const workers = (view) => view.attempts.filter((a) => a.role !== "verification");
export const bothRunning = (view) =>
  workers(view).filter((a) => a.state === "running" && a.pid).length === 2;
export const settledView = (view) =>
  !view.run.active &&
  !view.attempts.some((a) => ["queued", "running", "stopping"].includes(a.state));

// ----- The window -----

/** Suggest a correction and preview it in the Impact panel. The project does not change. */
export async function previewCorrection(page) {
  await bottomTab(page, "Impact");
  await page.getByRole("button", { name: "Suggest a correction" }).click();
  const form = page.getByRole("form", { name: "Proposed correction" });
  await form.waitFor();
  const proposal = { value: await form.getByLabel("Value").inputValue() };
  assert.notEqual(proposal.value, "");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page
    .getByRole("region", { name: "Preview" })
    .getByText("Preview. Nothing has changed.")
    .waitFor();
  return proposal;
}

/** A menu item of the title bar menus. */
export const menuItem = async (page, menu, item) => {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menuitem", { name: item, exact: true });
};

export const dispatchDialog = (page) => page.getByRole("dialog", { name: "Dispatch Run" });
/** The packet a dialog shows for a role (its digest, size and exact body), or null while it has none. */
export async function packetNow(dialog, role) {
  const region = dialog.getByRole("region", { name: role + " packet" });
  if (!(await region.count())) return null;
  const sha = await region
    .getByRole("definition")
    .filter({ hasText: /^[0-9a-f]{64}$/ })
    .innerText();
  const size = await region
    .getByRole("definition")
    .filter({ hasText: / bytes$/ })
    .innerText();
  const body = await region.getByLabel(role + " packet body").textContent();
  return { sha, bytes: Number(/^(\d+) bytes$/.exec(size)[1]), body };
}
/** The packets the host builds for these options, through the bridge. */
export async function hostPreview(page, project, focus, proposal, providers = {}) {
  const out = {};
  for (const role of ["implementation", "regression"])
    out[role] = await result(page, "context.preview", {
      project,
      focus,
      role,
      provider: providers[role] ?? "local",
      proposal,
      excluded: [],
      budget,
    });
  return out;
}

/** Open Run > Dispatch Run and wait until the dialog shows both packets. */
export async function openDispatch(page) {
  await page.getByRole("menuitem", { name: "Run", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dispatch Run", exact: true }).click();
  const dialog = dispatchDialog(page);
  await dialog.waitFor();
  await dialog.getByRole("region", { name: "Implementation packet" }).waitFor();
  await dialog.getByRole("region", { name: "Regression packet" }).waitFor();
  return dialog;
}

/** The runs panel: the Sessions tab of the right panel. */
export async function showSessions(page) {
  await rightTab(page, "Sessions");
  return page.getByRole("tabpanel", { name: "Sessions" });
}
export const selectedRun = (page) => page.getByRole("article", { name: "Selected run" });
export const runButton = (page, name) =>
  selectedRun(page)
    .getByRole("group", { name: "Run actions" })
    .getByRole("button", { name, exact: true });
export const attemptsOf = (page) =>
  selectedRun(page).getByRole("region", { name: "Attempts" }).getByRole("listitem");
/** What the panel says about the run: its state word. */
export async function panelState(page) {
  const text = await selectedRun(page).innerText();
  return text.split("\n")[0].trim();
}
export async function panelStateIs(page, word) {
  let says = "";
  await waitFor(
    async () => (says = await panelState(page)).startsWith(word),
    "the panel to say " + word,
    30000,
  ).catch((error) => {
    throw new Error(error.message + ' (it says "' + says + '")');
  });
}
/** The attempt rows of the panel as plain values, read from the words on screen. */
export async function attemptRows(page) {
  const out = [];
  for (const li of await attemptsOf(page).all()) {
    const text = await li.innerText();
    const field = (name) => new RegExp(name + "\\s*\\n?\\s*([^\\n]+)").exec(text)?.[1].trim();
    const [, title, number] = /^(Implementation|Regression|Verification) #(\d+)/.exec(text) ?? [];
    out.push({
      title,
      number: Number(number),
      text,
      pid: field("Process ID"),
      started: field("Started"),
      ended: field("Ended"),
      failure: field("Failure"),
    });
  }
  return out;
}
/** The tooltip of a control: the reason it is disabled, or what it does. */
export const reasonOf = (locator) => locator.getAttribute("title");

/** The processes of the machine as { pid, ppid, args }, on every system. */
const table = () => processTable().map((p) => ({ pid: p.pid, ppid: p.ppid, args: p.line }));
/**
 * The lemon-host serve process that the app started for this data folder: its command line names
 * the folder. On Unix it is a child of the app's main process. On Windows the app starts it
 * through lemon-host start (desktop/host.cts), which ends at once, so its parent is gone by now
 * and only the command line tells. Its own children are the workers.
 */
export function hostOfApp(box, appPid) {
  const found = hostProcesses(box, "serve").filter(
    (p) => process.platform === "win32" || p.ppid === appPid,
  );
  assert.equal(found.length, 1, "exactly one host process serves the data folder of the app");
  return found[0].pid;
}
/** The stand-in workers that are children of a host process. */
export const standInsOf = (hostPid) =>
  table()
    .filter((p) => p.ppid === hostPid && p.args.includes("stand-in"))
    .map((p) => p.pid);
/** Every process of a data folder: the host, its bridge clients and any stand-in below them. */
export function leftovers(box) {
  const mine = new Set(
    [...hostProcesses(box, "serve"), ...hostProcesses(box, "client")].map((p) => p.pid),
  );
  return table().filter(
    (p) => mine.has(p.pid) || (mine.has(p.ppid) && p.args.includes("stand-in")),
  );
}

/** Open the project of the host from the Projects list, as a person does after the app starts again. */
export async function openProject(page, name = "frame-lab") {
  await page
    .getByRole("list", { name: "Projects", exact: true })
    .getByRole("button", { name, exact: true })
    .click();
  await page.getByRole("application", { name: "Blueprint" }).waitFor();
}
