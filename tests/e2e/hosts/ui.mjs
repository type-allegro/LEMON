// Helpers for the remote host app tests. They drive the real window the way a person would, by
// role and accessible name, and read the truth back from the other host itself (a local client of
// tests/host.mjs on its root, and `lemon-host status --root`) or from the bridge, only to assert.
//
// The other computer is a second lemon-host on this machine: its own root inside the box of the
// test, 127.0.0.1 only, ports the test picks free, LEMON_EXTERNAL_PROVIDERS=off and
// LEMON_STAND_IN_HOLD_MS in its environment. Nothing here sets external providers to on.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  dispose,
  findProcesses,
  hostProcesses,
  launch,
  makeBox,
  processTable,
  result,
  waitFor,
} from "../app.mjs";
import { Client } from "../../host.mjs";
import {
  LOOPBACK,
  fingerprintOf,
  freePort,
  identity,
  pair,
  pairJson,
  serve,
  status,
} from "../../remote/tools.mjs";

export { result, waitFor, hostProcesses, findProcesses, processTable };
export { fingerprintOf, identity, freePort, pair, pairJson, status, LOOPBACK };

/** The words of ui/app/hosts/model.ts and docs/remote.md section 5. */
export const words = {
  idle: "Disconnected",
  connecting: "Connecting",
  connected: "Connected",
  lost: "Lost",
  refused: "Refused",
  incompatible: "Incompatible",
};
export const local = "This computer";

// ----- Processes -----

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
export const childrenOf = (pid) => processTable().filter((p) => p.ppid === pid);
/** The stand-in workers that are children of a host process. */
export const standInsOf = (pid) => childrenOf(pid).filter((p) => p.line.includes("stand-in"));
export async function gone(pids, what = "the processes") {
  await waitFor(() => !pids.some(alive), what + " to be gone " + pids.join(", "), 10000);
}

// ----- The other computer -----

/**
 * A second host on this machine, with a root of its own inside the box. `hold` is the time every
 * stand-in worker of this host waits before it replies (LEMON_STAND_IN_HOLD_MS).
 */
export async function startOther(box, hold) {
  mkdirSync(join(box.dir, "other"), { recursive: true });
  const root = join(box.dir, "other", "host");
  const env = { LEMON_EXTERNAL_PROVIDERS: "off", LEMON_STAND_IN_HOLD_MS: String(hold) };
  const other = { root, env, hold, server: null, dead: [] };
  other.rpc = (method, params = {}) => other.server.client.rpc(method, params);
  other.start = async () => {
    other.server = await serve(root, undefined, env);
    other.pid = other.server.process.pid;
    return other;
  };
  // A host that was killed: its local client ends with it.
  other.kill = async () => {
    const { process: child, client } = other.server;
    const ended = new Promise((done) => child.once("exit", done));
    child.kill();
    await ended;
    await client.close().catch(() => {});
    other.dead.push(child.pid);
  };
  other.stop = async () => {
    await other.server.stop();
  };
  await other.start();
  return other;
}
/** `lemon-host status --root` of the other computer: the text its operator would read. */
export function otherStatus(other) {
  const run = status(other.root);
  assert.equal(run.code, 0, run.out + run.err);
  return run.out;
}
/** The client line of `status`: its label, its ref and whether it is connected or away. */
export function clientLine(text) {
  const found = /^client (\S+) (c-[0-9a-f]{16}) (connected|away|refused)/m.exec(text);
  return found ? { label: found[1], ref: found[2], state: found[3] } : null;
}
/** The run lines of `status`: id, state and seq. */
export function runLines(text) {
  return [...text.matchAll(/^run (\S+) (\S+) seq (\d+)/gm)].map((m) => ({
    id: m[1],
    state: m[2],
    seq: Number(m[3]),
  }));
}
/** The fingerprint of the other host, from its own root. */
export const fingerprintOfRoot = (root) => fingerprintOf(identity(root));

// ----- One app start -----

/**
 * Prove that external providers are off: the Electron main process must say "off". Nothing is
 * dispatched before this has passed.
 */
async function proveOff(running) {
  const seen = await running.app.evaluate(() => process.env.LEMON_EXTERNAL_PROVIDERS);
  assert.equal(seen, "off", "LEMON_EXTERNAL_PROVIDERS must be off before a run is dispatched");
}

async function start(box, problems, { ready }) {
  const running = await launch(box, { env: { LEMON_EXTERNAL_PROVIDERS: "off" }, ready });
  const { page } = running;
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => problems.push("page error: " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push("console error: " + message.text());
  });
  const session = { ...running, safe: false, problems };
  try {
    await proveOff(session);
  } catch (error) {
    await running.close();
    throw error;
  }
  session.safe = true;
  return session;
}

/** After a test: no host, bridge or stand-in of its box is left. */
export function leftovers(box) {
  const mine = findProcesses(box.dir);
  const ids = new Set(mine.map((p) => p.pid));
  const workers = processTable().filter((p) => ids.has(p.ppid) && p.line.includes("stand-in"));
  return [...mine, ...workers.filter((w) => !ids.has(w.pid))];
}
export async function assertNothingLeft(box) {
  await waitFor(
    () => leftovers(box).length === 0,
    "the processes of the test to be gone",
    10000,
  ).catch(() => assert.deepEqual(leftovers(box), [], "processes left behind"));
}

/**
 * Run a test body against a fresh app in a fresh data folder, with the other computer. The body
 * gets the session, the other computer and `reopen`, which quits the app through the normal path
 * and starts it again on the same folder. A console error or a page error fails the test.
 * Nothing is left running afterwards.
 */
export async function withHosts(body, { hold = 4000 } = {}) {
  const box = makeBox();
  const problems = [];
  let session;
  let other;
  let value;
  try {
    other = await startOther(box, hold);
    session = await start(box, problems, { ready: true });
    const reopen = async ({ awayMs = 0, ready = false } = {}) => {
      await session.close();
      if (awayMs) await delay(awayMs);
      session = await start(box, problems, { ready });
      return session;
    };
    value = await body(session, { box, other, problems, reopen, current: () => session });
    assert.deepEqual(problems, [], "the window reported errors");
  } finally {
    if (session) await session.close();
    if (other?.server) await other.stop().catch(() => {});
    await dispose(box);
  }
  await assertNothingLeft(box);
  return value;
}

// ----- The window: the host menu and the status bar -----

export const statusButton = (page) => page.getByRole("contentinfo").getByRole("button").first();
/** What the status bar says about the current host: "<label> <State>". */
export const statusWords = async (page) =>
  (await statusButton(page).innerText()).replace(/\s+/g, " ").trim();
export const hostMessages = (page) => page.getByRole("group", { name: "Host messages" });

export async function waitStatus(page, label, state, ms = 30000) {
  const want = label + " " + words[state];
  await waitFor(
    async () => (await statusWords(page)) === want,
    `the status bar to say "${want}"`,
    ms,
  );
}

/** Open the host menu from the status bar. */
export async function openHostMenu(page) {
  await statusButton(page).click();
  const menu = page.getByRole("menu").first();
  await menu.waitFor();
  return menu;
}
/** The row of a host in the host menu: its label and its state word. */
export const hostRow = (page, label) =>
  page.getByRole("menuitem", {
    name: new RegExp("^" + escape(label) + " (" + Object.values(words).join("|") + ")\\b"),
  });
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The host menu as people read it: one text per host row. */
export async function hostMenuRows(page) {
  const menu = await openHostMenu(page);
  const rows = (await menu.getByRole("menuitem").allInnerTexts()).map((t) =>
    t.replace(/\s+/g, " ").trim(),
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  return rows;
}

/** An item of the submenu of a host in the host menu. Returns the menu item locator, still open. */
export async function hostItem(page, label, item) {
  await openHostMenu(page);
  await hostRow(page, label).click();
  return page.getByRole("menuitem", { name: item, exact: true });
}
/** Choose an action for a host from the host menu, with the pointer. */
export async function hostAction(page, label, item) {
  const entry = await hostItem(page, label, item);
  await entry.click();
}

// ----- The window: pairing -----

/** Open File > Add Host with the pointer and return its dialog. */
export async function openAddHost(page) {
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add Host", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add Host" });
  await dialog.waitFor();
  return dialog;
}
/** The text of a dialog's one-line paragraph "This computer's fingerprint is F." */
export const clientFingerprintOf = async (dialog) =>
  /fingerprint is ([0-9A-F]{4}(?:-[0-9A-F]{4}){3})/.exec(
    await dialog.getByRole("region", { name: "Pairing code" }).innerText(),
  )?.[1];

/**
 * Pair the other computer from the window: File > Add Host, a name, 127.0.0.1 and a port, the
 * code to the other host's `pair add --expect client --json`, the host's code pasted back, Finish.
 * Leaves the result step open (so a test can read it) unless `done` is set.
 */
export async function pairFromWindow(
  session,
  other,
  { label = "Studio", port, done = true, rehearse, again = false, replace = again } = {},
) {
  const { page } = session;
  port ??= await freePort();
  const dialog = again ? page.getByRole("dialog", { name: "Pair Again" }) : await openAddHost(page);
  await dialog.waitFor();
  if (!again) await dialog.getByLabel("Name").fill(label);
  await dialog.getByLabel("Address").selectOption(LOOPBACK);
  await dialog.getByLabel("Port").fill(String(port));
  await dialog.getByRole("button", { name: "Make code" }).click();
  const region = dialog.getByRole("region", { name: "Pairing code" });
  const refusal = dialog.getByRole("alert");
  await region.or(refusal).first().waitFor({ timeout: 5000 });
  if (await refusal.count())
    throw new Error("Make code was refused: " + (await refusal.first().innerText()));
  const code = (await region.getByRole("code").first().innerText()).trim();
  const clientFingerprint = await clientFingerprintOf(dialog);
  const added = pairJson(
    other.root,
    "add",
    "--name",
    label,
    "--code",
    code,
    "--expect",
    "client",
    ...(replace ? ["--replace"] : []),
  );
  await dialog.getByRole("button", { name: "Next" }).click();
  if (rehearse) await rehearse({ dialog, added, code });
  await dialog.getByRole("textbox", { name: "Host code" }).fill(added.code);
  await dialog.getByRole("button", { name: "Finish" }).click();
  const result_ = dialog.getByRole("region", { name: "Pairing result" });
  await result_.waitFor();
  const pairing = { label, port, code, clientFingerprint, added, dialog, result: result_ };
  if (done) {
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached" });
  }
  return pairing;
}

/** The view of one host from the bridge, by label. */
export async function hostView(page, label) {
  const { hosts } = await result(page, "hosts.list");
  return hosts.find((h) => h.label === label);
}
export const hostsList = async (page) => (await result(page, "hosts.list")).hosts;

/** Select a host with the host menu: "Use this host". The projects shown are then its own. */
export async function selectHost(page, label) {
  await hostAction(page, label, "Use this host");
  await waitFor(
    async () => (await result(page, "hosts.list")).current === (await hostView(page, label)).ref,
    "the host " + label + " to be current",
  );
}

/** Pair the other computer and wait until the window says Connected for it. */
export async function pairAndConnect(session, other, options = {}) {
  const pairing = await pairFromWindow(session, other, options);
  const view = await waitFor(
    async () => {
      const v = await hostView(session.page, pairing.label);
      return v?.state === "connected" ? v : null;
    },
    "the host " + pairing.label + " to be connected",
    40000,
  );
  return { ...pairing, view };
}

// ----- The window: runs on the current host -----

export const commandField = (page) => page.getByRole("button", { name: "Command Field" });
export const runRows = (page) => page.getByRole("list", { name: "Runs" }).getByRole("button");
export const eventsList = (page) => page.getByRole("list", { name: "Run events" });

/** The events the Activity panel lists: { seq, kind, away } in the order shown. */
export async function eventLines(page) {
  const texts = await eventsList(page).getByRole("listitem").allInnerTexts();
  return texts.map((text) => {
    const [, seq, kind] = /^(\d+)\s+\d\d:\d\d:\d\d\s+(\S+)/.exec(text.trim()) ?? [];
    return { seq: Number(seq), kind, away: /While you were away\s*$/.test(text.trim()), text };
  });
}

/** Everything the host knows about a run, in order, from the other host itself. */
export async function hostEvents(other, project, run) {
  const all = await other.rpc("run.events", { project, run, after: 0, limit: 1000 });
  assert.equal(all.more, false);
  all.events.forEach((e, i) => assert.equal(e.seq, i + 1, "event numbers have no gap"));
  return all.events;
}
export const hostRun = (other, project, run) => other.rpc("run.show", { project, run });
export async function onlyRun(other, project) {
  const { runs } = await other.rpc("run.list", { project });
  assert.equal(runs.length, 1, "one run on the other host");
  return runs[0].id;
}

/** Wait until the other host's `status` says what the test expects of its run. */
export async function waitOtherRun(other, state, ms = 40000) {
  let seen = "";
  await waitFor(
    () => {
      seen = otherStatus(other);
      return runLines(seen).some((r) => r.state === state);
    },
    `lemon-host status to show a run ${state}; it said: ${seen.replace(/\s+/g, " ")}`,
    ms,
  );
  return seen;
}

/** Processes that this box's app started to reach a paired host: `lemon-host client … --link`. */
export const linkChildren = (box) =>
  findProcesses("client", "--root", box.host, "--link").map(({ pid, ppid }) => ({ pid, ppid }));

// ----- The window: what must never be shown -----

/**
 * Every 64-digit hexadecimal string the window shows as text or in a tooltip, a name or a value,
 * except the SHA-256 of a packet (a digest, shown on purpose) and the bodies of packets. A host's key
 * is such a string: the window names a host by its label and its fingerprint, never by its key.
 */
export const hexKeysOnScreen = (page) =>
  page.evaluate(() => {
    const hex = /\b[0-9a-f]{64}\b/gi;
    const digests = new Set(
      [...document.querySelectorAll('output[aria-label="Packet SHA-256"]')].map((e) =>
        (e.textContent ?? "").trim().toLowerCase(),
      ),
    );
    const found = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest("pre")) continue;
      const own = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join(" ");
      const attrs = ["title", "aria-label", "aria-description", "value", "placeholder"]
        .map((a) => el.getAttribute(a) ?? "")
        .join(" ");
      for (const m of (own + " " + attrs).matchAll(hex))
        if (!digests.has(m[0].toLowerCase())) found.push(m[0]);
    }
    return found;
  });

/** New Project from the sidebar's button with a template and a name. Returns the new project's ID. */
export async function createNamed(page, { template = "Frame lab sample", name }) {
  const before = new Set((await result(page, "project.list")).projects.map((p) => p.id));
  await page
    .getByRole("complementary", { name: "Project" })
    .getByRole("button", { name: "New Project" })
    .click();
  const dialog = page.getByRole("dialog", { name: "New Project" });
  await dialog.waitFor();
  await dialog.getByLabel("Template").selectOption({ label: template });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("application", { name: "Blueprint" }).waitFor();
  const made = await waitFor(
    async () => (await result(page, "project.list")).projects.find((p) => !before.has(p.id)),
    "the new project " + name + " on the host",
  );
  return made.id;
}
/** The names of the projects the sidebar lists. */
export const listedProjects = async (page) =>
  (await page.getByRole("list", { name: "Projects" }).getByRole("listitem").allInnerTexts()).map(
    (t) => t.trim(),
  );

/** Prints how long a test has run, when HOSTS_TRACE is set. Never changes a result. */
const began = Date.now();
export function trace(label) {
  if (process.env.HOSTS_TRACE) console.log(((Date.now() - began) / 1000).toFixed(1), label);
}
