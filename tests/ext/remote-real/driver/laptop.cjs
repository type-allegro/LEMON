"use strict";
// The person at the laptop (docs/extension.md section 15, row B06 of section 0): pairs the desktop,
// watches a session the desktop started, approves one command and denies one, sends a message, has a
// Run done on the desktop and applies it once, starts a task there, loses the link for more than a
// minute while the desktop goes on, and compares every event of both computers by ID. The desktop's
// person is desktop.cjs, asked through relay.cjs.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { Missing, exec, sleep } = require("./base.cjs");
const { compare, parse, reading } = require("./events.cjs");
const { Forwarder, freePort } = require("./forwarder.cjs");
const { Desktop } = require("./relay.cjs");
const script = require("./script.cjs");

const DESKTOP = "desktop";
const FRAME = { width: 1600, height: 1000 };
/** A frame of a real screen has thousands of colors; a blank or loading one far fewer. */
const MIN_COLORS = 1500;
/** How long the link stays cut. The row asks for 60 s at least. */
const CUT_MS = 75_000;
const THEMES = {
  light: ["Light 2026", "vscode-light"],
  hc: ["Default High Contrast", "vscode-high-contrast"],
  dark: ["Dark 2026", "vscode-dark"],
};

let forwarder = null;

// ----------------------------------------------------------------------------------- frames

async function windowId() {
  const { stdout } = await exec("xdotool", ["search", "--onlyvisible", "--class", "code"]);
  const id = stdout.trim().split("\n").at(-1);
  if (!id) throw new Error("No visible VS Code window.");
  return id;
}

async function sizeWindow() {
  const id = await windowId();
  await exec("xdotool", [
    "windowmove",
    id,
    "0",
    "0",
    "windowsize",
    id,
    String(FRAME.width),
    String(FRAME.height),
  ]);
  await sleep(800);
}

async function setTheme(d, key) {
  const [name, mark] = THEMES[key];
  await vscode.workspace
    .getConfiguration("workbench")
    .update("colorTheme", name, vscode.ConfigurationTarget.Global);
  await d.until(
    "the " + name + " colors in the window",
    () =>
      d.page.inViews("(doc, win, mark) => (doc.body.classList.contains(mark) ? true : null)", mark),
    15_000,
  );
}

/** The files of desktop that Follow opened beside the window. */
const followedTabs = () =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.scheme === "lemon-version",
    );
const followedName = (tab) => tab.input.uri.path.replace(/^\/+/, "");

/**
 * Closes those files, as a person does who wants the window's whole width: the frames are of the
 * window alone, like their mockups.
 */
async function closeFollowed(d) {
  for (let i = 0; i < 4 && followedTabs().length > 0; i += 1) {
    const open = followedTabs();
    for (const tab of open) {
      const name = followedName(tab);
      if (!d.facts.followed.includes(name)) d.facts.followed.push(name);
    }
    await vscode.window.tabGroups.close(open, true);
    await sleep(800);
  }
}

/**
 * Saves the VS Code window as <out>/B06/<name>.png. The texts must be on the screen first, so a
 * frame that is blank, loading, or of another tab fails instead of being kept.
 */
async function shot(d, name, texts, { paint, keepNotices = false } = {}) {
  if (!keepNotices) await vscode.commands.executeCommand("notifications.clearAll");
  await closeFollowed(d);
  await (paint ?? (() => d.window.painted()))();
  let missing = texts;
  const complete = async () => {
    const all = (await d.page.texts()).toLowerCase();
    missing = texts.filter((text) => !all.includes(text.replace(/\s+/g, " ").toLowerCase()));
    return missing.length === 0;
  };
  const incomplete = (when) =>
    new Missing(
      name + ".png " + when + " " + missing.map((t) => JSON.stringify(t)).join(", ") + ".",
    );
  await d.until("the texts of " + name, complete, 15_000, 300).catch(() => {
    throw incomplete("would not show");
  });
  if (keepNotices) await d.page.expandNotices();
  await sleep(500);
  const outer = await d.page.outerScroll();
  if (outer?.by > 0) throw new Missing(name + ".png: the page is scrolled out of its window.");
  if (outer?.could > 0)
    d.log(name + ": the page can scroll " + outer.could + " px out of its window: " + outer.below);
  const rel = "B06/" + name + ".png";
  const file = path.join(d.plan.out, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await exec("import", ["-window", await windowId(), file]);
  // A page can change between the look and the picture: what the frame is for is still there.
  if (!(await complete())) throw incomplete("lost, while it was taken,");
  const { stdout } = await exec("identify", ["-format", "%w %h %k", file]);
  const [width, height, colors] = stdout.trim().split(" ").map(Number);
  if (width !== FRAME.width || height !== FRAME.height)
    throw new Error(
      rel + " is " + width + " x " + height + ", not " + FRAME.width + " x " + FRAME.height + ".",
    );
  if (colors < MIN_COLORS)
    throw new Error(rel + " has " + colors + " colors: a blank or loading frame.");
  d.files.push(rel);
  d.log("wrote " + rel);
}

async function shotThemes(d, name, texts) {
  for (const key of Object.keys(THEMES)) {
    await setTheme(d, key);
    await shot(d, name + "-" + key, texts);
  }
}

// ------------------------------------------------------------------------- what the window holds

const remoteOf = (d) => d.mod("remote/index.js").activeRemote();
const view = (d) => d.window.state.hosts.find((host) => host.id === DESKTOP);
const linked = (d, state, ms = 60_000) =>
  d.until("desktop " + state, () => (view(d)?.state === state ? view(d) : undefined), ms, 100);
const rowOf = (d, id) =>
  d.window.state.sessions.find((row) => row.host === DESKTOP && row.session.id === id);
const selected = (d, id) => {
  const now = d.window.state.selected;
  return now?.host === DESKTOP && now.session.id === id ? now : undefined;
};

/** Opens a desktop session by its row in the list, as a click does. */
async function openSession(d, id) {
  if (!d.window.isReady || selected(d, id) === undefined) {
    await d.openWindow();
    const row = await d.until("the row of desktop session " + id, () => rowOf(d, id), 45_000);
    await d.press(
      "the row of desktop session " + id,
      "[data-session-row]",
      row.session.title.replace(/\s+/g, " ").trim(),
    );
    await d.until("desktop session " + id + " open", () => selected(d, id), 20_000);
  }
  await d.openWindow();
}

/** Presses Approve or Deny on the card of an approval of the open session. */
async function answer(d, desktop, session, approval, label) {
  await openSession(d, session);
  const card = '.ap-card[data-approval="' + approval.id + '"] ';
  const pressedAt = Date.now();
  await d.press(
    label,
    card + (label === "Approve" ? ".ap-primary" : ".ap-actions > .ap-secondary"),
    label,
  );
  const decided = await d.until(
    label + " to reach the desktop",
    async () => {
      const there = (await desktop.ask("session", { id: session })).approvals.find(
        (a) => a.id === approval.id,
      );
      return there.state === "pending" ? undefined : there;
    },
    30_000,
    400,
  );
  const wanted = label === "Approve" ? "approved" : "denied";
  if (decided.state !== wanted || decided.decidedBy !== "person")
    throw new Missing(
      label + " ended as " + decided.state + " by " + decided.decidedBy + " on the desktop.",
    );
  const tookMs = took(
    d,
    label + " " + approval.detail.command,
    pressedAt,
    stampedThere(d, decided.decided, pressedAt),
  );
  // The laptop's own card goes a moment later: until then the window still holds the request.
  await d.until(
    label + " to show on the laptop",
    () => !pendingOf(d, session).some((a) => a.id === approval.id),
    20_000,
  );
  return { command: approval.detail.command, state: decided.state, tookMs };
}

/** The requests the laptop's window shows as waiting in the open session. */
const pendingOf = (d, session) =>
  (selected(d, session)?.approvals ?? []).filter((a) => a.state === "pending");

/**
 * The pending approval of the open session whose command holds this text. A request nobody planned
 * (a real agent may try something else) is denied and written down; it never stops an unattended run.
 */
async function approval(d, desktop, session, holds, ms = 180_000) {
  await openSession(d, session);
  // What waits on the desktop has to show here within seconds; one that does not is lost to the
  // person at the laptop, and a longer wait would only hide it.
  const LATE_MS = 20_000;
  let asked = Date.now();
  let waitsSince = null;
  return d.until(
    "the request to run " + holds,
    async () => {
      const waiting = pendingOf(d, session);
      const wanted = waiting.find((a) => (a.detail.command ?? "").includes(holds));
      if (wanted) return wanted;
      for (const other of waiting) await refuse(d, desktop, session, other);
      if (Date.now() - asked > 3000) {
        asked = Date.now();
        const there = (await desktop.ask("session", { id: session })).approvals;
        const waits = there.some((a) => a.state === "pending" && a.command.includes(holds));
        waitsSince = waits ? (waitsSince ?? asked) : null;
        if (waitsSince && Date.now() - waitsSince > LATE_MS)
          throw new Missing(
            "The request to run " +
              holds +
              " has waited on the desktop for " +
              LATE_MS / 1000 +
              " s and does not show in the laptop's window.",
          );
      }
      return undefined;
    },
    ms,
    300,
  );
}

async function refuse(d, desktop, session, other) {
  d.facts.unplanned.push(other.detail.command ?? other.toolName);
  d.log("a request nobody planned: " + (other.detail.command ?? other.toolName));
  await answer(d, desktop, session, other, "Deny");
}

/** Waits until a desktop session has done its turn; denies what nobody planned. */
async function turnDone(d, desktop, session, ms = 300_000) {
  return d.until(
    "the turn of desktop session " + session,
    async () => {
      const there = await desktop.ask("session", { id: session });
      if (there.approvals.some((a) => a.state === "pending")) {
        await openSession(d, session);
        for (const a of pendingOf(d, session)) await refuse(d, desktop, session, a);
      }
      return there.running ? undefined : there;
    },
    ms,
    1500,
  );
}

/**
 * Waits until Follow has opened the newest file of a session that rests: none comes after it, so
 * none comes between the look at a frame and its picture.
 */
async function followRests(d, session) {
  await remoteOf(d).watch.settled(30_000);
  await openSession(d, session);
  const { followedLocation } = d.mod("follow.js");
  const now = selected(d, session);
  const newest = now.events
    .map((event) => followedLocation(event, now.session))
    .filter(Boolean)
    .reduce((a, b) => (a && a.event.id > b.event.id ? a : b), undefined);
  if (!newest) return;
  await d.until(
    "Follow files to open " + newest.path,
    () => (followedTabs().some((tab) => followedName(tab) === newest.path) ? true : undefined),
    60_000,
    100,
  );
}

async function sendMessage(d, session, text) {
  await openSession(d, session);
  const composer = "form.session-composer ";
  if (await d.page.see(composer + '[role="radio"]', "Message"))
    await d.press("Message in the composer", composer + '[role="radio"]', "Message");
  await d.fill("the message", composer + "textarea", text);
  await d.press("Send", composer + ".session-send", d.l10n("session.send"));
}

/** A time that desktop.md gives, with when it was: the load of both computers is put beside it. */
function took(d, what, from, to = Date.now()) {
  d.facts.spans.push({ what, from, to });
  return to - from;
}

/**
 * When something happened on the desktop, by the desktop's own stamp, in this computer's time. The
 * test's own look at the desktop goes a road that can stand still for half a minute under load.
 */
function stampedThere(d, at, from) {
  return Math.max(from, Math.round(at - d.facts.clockAhead));
}

// ------------------------------------------------------------------------------- the scenario

exports.run = async (d) => {
  const f = d.facts;
  Object.assign(f, { started: Date.now(), unplanned: [], spans: [], laptop: {}, drops: [] });
  f.followed = [];
  f.laptop = {
    lemon: d.ext.packageJSON.version,
    vscode: vscode.version,
    system: process.platform + " " + process.arch,
  };
  const desktop = (d.desktop = new Desktop(d.plan.relay, (line) => d.log(line)));
  const real = d.plan.real;
  const model = real ? d.plan.model : undefined;
  f.desktop = await desktop.ask("hello");
  // The two clocks may differ: how far the desktop's is ahead, from the shortest of a few questions.
  for (let i = 0; i < 5; i += 1) {
    const asked = Date.now();
    const { at } = await desktop.ask("seq");
    const within = Math.round((Date.now() - asked) / 2);
    if (f.clockWithin === undefined || within < f.clockWithin)
      Object.assign(f, { clockWithin: within, clockAhead: at - asked - within });
  }
  await d.openWindow();
  await sizeWindow();
  await vscode.commands.executeCommand("workbench.action.closeSidebar");
  await vscode.commands.executeCommand("workbench.action.closePanel");

  const received = await pair(d, desktop, f);
  const first = await approveAndDeny(d, desktop, f, model);
  await message(d, desktop, f, first);
  await runThere(d, desktop, f, model);
  const second = await newTaskThere(d, desktop, f, model);
  await cut(d, desktop, f, { first, second, received });
  await compareEvents(d, desktop, f, received);
  await unpair(d, desktop, f);
  await desktop.ask("quit", {}, 90_000);
  f.ended = Date.now();
};

exports.failed = async (d) => {
  // The picture first: with the forwarder stopped the window would say Reconnecting.
  try {
    fs.writeFileSync(path.join(d.plan.pictures, "laptop-failed.png"), await d.page.picture());
    fs.writeFileSync(path.join(d.plan.pictures, "laptop-failed.txt"), await d.page.texts());
  } finally {
    forwarder?.stop();
  }
  // What the desktop holds at the same moment, beside what the laptop shows.
  const desktop = d.desktop;
  if (!desktop) return;
  const there = [];
  for (const session of await desktop.ask("sessions"))
    there.push(await desktop.ask("session", { id: session.id }));
  fs.writeFileSync(
    path.join(d.plan.pictures, "desktop-failed.json"),
    JSON.stringify(there, null, 2),
  );
  await desktop.ask("picture", { name: "at-failure" });
};

/** 1. LEMON: Pair with desktop… here, LEMON: Accept a Laptop… there. */
async function pair(d, desktop, f) {
  const started = Date.now();
  void vscode.commands.executeCommand("lemon.pairDesktop");
  const words = (key, args) => d.l10n(key, args, { webview: false });
  const shown = await d.dialog(
    "the laptop's code",
    words("remote.pair.show"),
    words("remote.pair.copy"),
  );
  const box = await d.quick("the box for the desktop's code", words("remote.pair.paste"));
  if (box.value) throw new Missing("The box for the desktop's code was not empty.");
  const code = (await vscode.env.clipboard.readText()).trim();
  if (!code.startsWith("lemonc1"))
    throw new Missing("Copy and Continue did not copy a pairing code.");
  const accepted = await desktop.ask("accept", { code }, 120_000);
  // Every event the window applies from here on, in the order it applies it (section 5.3).
  const received = [];
  const pasted = Date.now();
  await d.page.quickType(accepted.code);
  const remote = await d.until(
    "the desktop in the window",
    () => remoteOf(d) ?? undefined,
    45_000,
    5,
  );
  remote.watch.options.onEvents = (workspace, events) => {
    if (workspace !== f.desktop.workspaceId) return;
    for (const { id, seq, at, kind, session } of events)
      received.push({ id, seq, at, kind, session, when: Date.now() });
  };
  const connected = await linked(d, "connected", 90_000);
  const connectedAt = Date.now();
  const there = await desktop.ask("paired");
  f.pairing = {
    tookMs: connectedAt - started,
    connectedMs: took(d, "Pairing: from the desktop's code to connected", pasted, connectedAt),
    rttMs: connected.rttMs,
    label: accepted.label,
    laptopSeenAsItself: accepted.fingerprint !== null && shown.text.includes(accepted.fingerprint),
    desktopSeenAsItself: there.fingerprint === remote.fingerprint,
    host: DESKTOP,
  };
  d.log("paired and connected");
  if (!f.pairing.laptopSeenAsItself || !f.pairing.desktopSeenAsItself)
    d.problem("The fingerprints the two computers show for each other differ.");
  let before = "connected";
  // How the client of each connection ended: a drop nobody planned is told by its code and words.
  const watchClient = () => {
    const { child } = remote.link;
    let words = "";
    child?.stderr?.on("data", (data) => (words = (words + data).slice(-300)));
    child?.once("close", (code, signal) =>
      d.log("the link's client " + child.pid + " ended: " + (signal ?? code) + " " + words.trim()),
    );
  };
  watchClient();
  remote.link.onChange(() => {
    if (remote.link.state === before) return;
    before = remote.link.state;
    f.drops.push({ at: Date.now(), state: before });
    if (before === "connected") watchClient();
  });
  return received;
}

/** 2. A session the desktop started itself: one command approved, one denied, from the laptop. */
async function approveAndDeny(d, desktop, f, model) {
  await desktop.ask("standins", { claude: script.first.steps });
  const task = await desktop.ask(
    "startTask",
    { tool: "claude-code", prompt: script.first.prompt },
    120_000,
  );
  f.first = { session: task.session, tools: task.tools };
  const seen = Date.now();
  await d.until("the desktop's session in the laptop's list", () => rowOf(d, task.session), 45_000);
  f.first.listedMs = Date.now() - seen;
  await openSession(d, task.session);
  const one = await approval(d, desktop, task.session, "mark.js approved");
  await d.until(
    "the card on screen",
    () => d.page.see('.ap-card[data-approval="' + one.id + '"]'),
    15_000,
  );
  await shotThemes(d, "remote-connected", [
    d.l10nHead("session.desktopGroupShort"),
    d.l10n("session.connected"),
    d.l10n("remote.connection"),
    d.l10n("approval.approve"),
    d.l10n("approval.deny"),
    d.l10n("approval.desktop"),
    "mark.js approved",
  ]);
  f.approved = await answer(d, desktop, task.session, one, "Approve");
  // The session stands still at its second request: the row of the first and what it did are there.
  const two = await approval(d, desktop, task.session, "mark.js denied");
  const allowed = d.l10n("steps.approvedTo", {
    request: d.l10n("steps.request.run", { command: f.approved.command }),
  });
  await shot(
    d,
    "remote-approved-dark",
    [allowed, d.l10nHead("session.desktopGroupShort"), "marks/approved.txt"],
    {
      paint: async () => {
        await d.window.painted();
        await d.until(
          "the row “" + allowed + "”",
          () => d.page.reveal(".lm-step", allowed),
          15_000,
        );
      },
    },
  );
  f.denied = await answer(d, desktop, task.session, two, "Deny");
  const marks = await d.until(
    "the approved command to have run on the desktop",
    async () => {
      const files = await desktop.ask("files", {
        paths: ["marks/approved.txt", "marks/denied.txt"],
      });
      return files["marks/approved.txt"] ? files : undefined;
    },
    60_000,
    700,
  );
  f.approved.left = marks["marks/approved.txt"].text.trim();
  f.denied.left = marks["marks/denied.txt"];
  if (model && !(await desktop.ask("session", { id: task.session })).model?.includes(model))
    d.problem("The desktop's session does not run on " + model + ".");
  return task.session;
}

/** 3. A message to the running desktop session. */
async function message(d, desktop, f, session) {
  await d.until(
    "the desktop's session at work on its notes",
    async () => ((await desktop.ask("folder", { path: "notes" })).length > 0 ? true : undefined),
    120_000,
    700,
  );
  const before = await desktop.ask("session", { id: session });
  const sent = Date.now();
  await sendMessage(d, session, script.message.prompt);
  const arrived = await d.until(
    "the message in the desktop's journal",
    async () =>
      (await desktop.ask("session", { id: session })).prompts.find((p) =>
        p.text.includes(script.message.word),
      ),
    45_000,
    500,
  );
  const arrivedAt = stampedThere(d, arrived.at, sent);
  took(d, "The message: from Send to the desktop's journal", sent, arrivedAt);
  const reached = await d.until(
    "the agent to do what the message asks",
    async () =>
      (await desktop.ask("files", { paths: [script.message.file] }))[script.message.file] ??
      undefined,
    240_000,
    1000,
  );
  took(
    d,
    "The message: from Send to its effect on the desktop",
    sent,
    stampedThere(d, reached.written, sent),
  );
  f.message = {
    session,
    during: before.running ? "the agent's turn" : "a pause between two turns",
    journalMs: arrivedAt - sent,
    event: arrived.id,
    file: script.message.file,
    holds: reached.text.includes(script.message.word),
    readByStandIn: await desktop.ask("standinRead", { text: script.message.word }),
  };
  if (!f.message.holds)
    d.problem(script.message.file + " on the desktop does not hold the word of the message.");
  if (f.message.readByStandIn === false) d.problem("The stand-in agent never read the message.");
  await turnDone(d, desktop, session);
  f.checkedDenied = (await desktop.ask("files", { paths: ["marks/denied.txt"] }))[
    "marks/denied.txt"
  ];
  if (f.denied.left || f.checkedDenied)
    throw new Missing("The denied command had an effect on the desktop.");
  await followRests(d, session);
  await shot(d, "remote-message-dark", [script.message.word, d.l10n("remote.connection")]);
}

/**
 * A message to an agent of the Run while it works, from its session: opened by the agent's line under
 * the Run in the list, which names the agent and not the session.
 */
async function messageToRun(d, desktop, f, session) {
  await d.openWindow();
  for (let nth = 2; selected(d, session) === undefined; nth = nth === 2 ? 3 : 2) {
    await d.press(
      "the line of agent " + (nth - 1) + " of the Run",
      ".session-run > .session-run-agent:nth-child(" + nth + ")",
    );
    await d
      .until("desktop session " + session + " open", () => selected(d, session), 5000)
      .catch(() => undefined);
    if (Date.now() - f.run.started > 120_000)
      throw new Missing("No line of the Run opened session " + session + ".");
  }
  await d.openWindow();
  // The agent goes on writing: with Follow on, a file could open beside the window in the frame.
  if (d.window.following(selected(d, session).session)) {
    await d.press("Follow files", ".session-live-controls label", d.l10n("session.follow"));
    await d.until("Follow files off", () =>
      selected(d, session) && !d.window.following(selected(d, session).session) ? true : undefined,
    );
  }
  const { message } = script.run;
  const before = await desktop.ask("session", { id: session });
  const sent = Date.now();
  await sendMessage(d, session, message.prompt);
  const arrived = await d.until(
    "the message in the journal of the Run's agent",
    async () =>
      (await desktop.ask("session", { id: session })).prompts.find((p) =>
        p.text.includes(message.word),
      ),
    45_000,
    500,
  );
  const arrivedAt = stampedThere(d, arrived.at, sent);
  took(d, "The message to the Run's agent: from Send to the desktop's journal", sent, arrivedAt);
  await shot(d, "remote-run-message-dark", [message.word, d.l10n("remote.connection")]);
  f.run.message = {
    session,
    during: before.running ? "its turn" : "a pause between two turns",
    journalMs: arrivedAt - sent,
    event: arrived.id,
    file: message.file,
  };
}

/**
 * 4. A Run of two agents on the desktop: watched, one agent sent a message, approved, applied once,
 * Approve pressed again.
 */
async function runThere(d, desktop, f, model) {
  const words = (key, args) => d.l10n(key, args, { webview: false });
  await desktop.ask("standins", { claude: script.run.claude, codex: script.run.codex });
  const form = ".rn-form ";
  const started = Date.now();
  void vscode.commands.executeCommand("lemon.newRun");
  await d.until("the New Run form", () => d.page.see(".rn-form"), 30_000);
  await d.fill("the Run's task", form + "textarea", script.run.task);
  await d.fill("the Run's title", form + ".rn-form-row input", script.run.title, 0);
  await d.choose("the Run's computer", form + ".rn-form-row select", DESKTOP);
  await d.press("Add agent", form + ".rn-form-agents button", d.l10n("run.form.addAgent"));
  await d.until("the second agent's row", () =>
    d.page.fill(form + ".rn-form-agent input", script.run.extra[1], 3),
  );
  await d.fill(
    "the first agent's extra instruction",
    form + ".rn-form-agent input",
    script.run.extra[0],
    1,
  );
  if (model) {
    // Real agents: both are Claude Code on the named model. The form has no effort for Codex.
    await d.choose("the second agent", form + ".rn-form-agent select", "claude-code", 1);
    await d.fill("the first agent's model", form + ".rn-form-agent input", model, 0);
    await d.fill("the second agent's model", form + ".rn-form-agent input", model, 2);
  }
  await d.fill("the verify command", form + ".rn-form-row input.rn-mono", "npm test");
  await d.press("Start of the Run", form + "button[type=submit]", d.l10n("run.form.start"));
  // The first start on the desktop asks once, naming the desktop's fingerprint (decision 004).
  await d.dialog(
    "the question before the first start on the desktop",
    "on desktop (",
    words("remote.confirmStart.action"),
  );
  const panels = d.mod("runs.js").activeRunPanels();
  const run = await d
    .until(
      "the Run's tab",
      () => {
        const entry = panels.active();
        return entry?.host === DESKTOP && entry.lastState ? entry.lastState.run : undefined;
      },
      60_000,
      300,
    )
    .catch((error) => {
      // A start that takes desktop longer than the link waits for an answer (30 s) drops the link,
      // and is sent again after it: the Run is there then, and its tab should be here.
      const again = remoteOf(d).link.reconciled;
      if (again?.method !== "coderun.start") throw error;
      throw new Missing(
        "The link dropped while desktop started the Run. The start was " +
          again.outcome +
          " there, and the Run's tab did not open on the laptop.",
      );
    });
  f.run = {
    id: run.id,
    number: run.number,
    started,
    agents: run.agents.map((a) => a.tool),
    createdMs: Date.now() - started,
  };
  const now = () => panels.stateOf(run.id)?.run;
  const paint = () => panels.painted(run.id, DESKTOP);
  await d.until(
    "both agents at work",
    () => (now()?.agents.every((a) => a.session !== null) ? true : undefined),
    90_000,
    300,
  );
  await shot(
    d,
    "remote-run-dark",
    ["Run #" + run.number, d.l10n("remote.page.desktop"), "Claude Code"],
    { paint },
  );
  await messageToRun(d, desktop, f, now().agents[0].session);
  await panels.open(run.id, DESKTOP);
  const verified = await d.until(
    "the Run merged and verified on the desktop",
    async () => {
      const state = now();
      if (["cancelled", "rejected", "interrupted"].includes(state?.state))
        throw new Missing("The Run ended " + state.state + ".");
      if (state?.agents.some((a) => a.state === "failed" || a.state === "lost"))
        throw new Missing(
          "An agent of the Run failed: " + JSON.stringify(state.agents.map((a) => a.failure)),
        );
      for (const row of d.window.state.sessions.filter(
        (r) => r.host === DESKTOP && r.pending > 0,
      )) {
        await openSession(d, row.session.id);
        for (const a of pendingOf(d, row.session.id)) await refuse(d, desktop, row.session.id, a);
        await panels.open(run.id, DESKTOP);
      }
      if (state?.merge.conflicts.some((c) => !c.resolved)) await d.page.press(".rn-side .rn-btn");
      return state?.state === "verified" && state.verification?.passed ? state : undefined;
    },
    420_000,
    600,
  );
  f.run.verifiedMs = took(d, "The Run: from the New Run form to merged and verified", started);
  f.run.verification = verified.verification.command + " exit " + verified.verification.exitCode;
  f.run.branch = verified.base.branch;
  f.run.sessions = verified.agents.map((a) => a.session).filter((id) => id !== null);
  const changed = verified.merge.changes.map((c) => c.path);
  const before = await desktop.ask("files", { paths: changed });

  await panels.open(run.id, DESKTOP);
  await d.press("Approve and apply", ".rn-footer button", d.l10n("run.footer.approve"));
  await d.press(
    "Apply to the branch…",
    ".ch-footer button.ch-btn.primary",
    d.l10n("changes.footer.runApply", { branch: verified.base.branch }),
    45_000,
  );
  const asked = await d.dialog(
    "the question before the Run is applied",
    "Run #" + run.number,
    words("runs.approve.apply", { branch: verified.base.branch }),
  );
  const said = await d.notice("the applied Run", "applied once", 90_000);
  const applied = await desktop.ask("run", { id: run.id });
  const after = await desktop.ask("files", { paths: changed });
  await panels.open(run.id, DESKTOP);
  await d.until(
    "the Run's tab showing it applied",
    () => (now()?.state === "approved" ? true : undefined),
    30_000,
  );
  // Approve again: the palette's LEMON: Approve Run, with the Run's tab in front.
  await vscode.commands.executeCommand("notifications.clearAll");
  void vscode.commands.executeCommand("lemon.approveRun");
  const again = await d.notice("the answer to the second Approve", "already applied", 45_000);
  await shot(d, "remote-run-applied-dark", ["Applied once at", d.l10n("remote.page.desktop")], {
    paint,
    keepNotices: true,
  });
  const last = await desktop.ask("run", { id: run.id });
  const untouched = await desktop.ask("files", { paths: changed });
  const { message } = script.run;
  Object.assign(f.run.message, {
    holds: after[message.file]?.text.includes(message.word) === true,
    readByStandIn: await desktop.ask("standinRead", { text: message.word }),
  });
  if (!f.run.message.holds)
    d.problem(message.file + " of the Run does not hold the word of the message to its agent.");
  if (f.run.message.readByStandIn === false)
    d.problem("The stand-in agent of the Run never read the message.");
  const count = (list, kind) => list.events.filter((e) => e.kind === kind).length;
  Object.assign(f.run, {
    files: changed,
    asked: asked.text,
    said,
    again,
    state: last.state,
    events: last.events,
    approvedEvents: count(last, "run.approved"),
    repeatedEvents: count(last, "run.applyRepeated"),
    changedByApply: changed.filter((rel) => before[rel]?.sha256 !== after[rel]?.sha256).length,
    sameAfterSecond: changed.every(
      (rel) =>
        after[rel]?.sha256 === untouched[rel]?.sha256 &&
        after[rel]?.written === untouched[rel]?.written,
    ),
    hashes: Object.fromEntries(
      changed.map((rel) => [
        rel,
        [before[rel]?.sha256, after[rel]?.sha256, untouched[rel]?.sha256],
      ]),
    ),
  });
  if (applied.state !== "approved" || f.run.approvedEvents !== 1)
    throw new Missing("The Run has " + f.run.approvedEvents + " run.approved events, 1 expected.");
  if (f.run.changedByApply !== changed.length)
    throw new Missing("Apply did not write every file of the Run on the desktop.");
  if (!f.run.sameAfterSecond) throw new Missing("The second Approve wrote a file on the desktop.");
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputWebview &&
        !tab.input.viewType.endsWith("lemon.session"),
    );
  await vscode.window.tabGroups.close(tabs, true);
}

/** 5. A task started on the desktop from the laptop's composer; its request stays open for the cut. */
async function newTaskThere(d, desktop, f, model) {
  const tool = model ? "claude-code" : "codex";
  await desktop.ask("standins", { codex: script.second.steps });
  await openSession(d, f.first.session);
  await d.press(
    "New task on desktop",
    'form.session-composer [role="radio"]',
    d.l10n("remote.newTaskOn"),
  );
  const known = new Set((await desktop.ask("sessions")).map((s) => s.id));
  const pressed = Date.now();
  await d.compose({ host: DESKTOP, tool, model, prompt: script.second.prompt });
  const there = await d.until(
    "the new session on the desktop",
    async () =>
      (await desktop.ask("sessions")).find((s) => !known.has(s.id) && s.origin === "driven"),
    60_000,
    500,
  );
  f.second = {
    session: there.id,
    tool,
    startedMs: took(d, "New task on desktop: from writing it to its session there", pressed),
  };
  await d.until("the new session in the laptop's list", () => rowOf(d, there.id), 45_000);
  await openSession(d, there.id);
  f.second.approval = (await approval(d, desktop, there.id, "mark.js new-task")).id;
  return there.id;
}

/** The lemon-host client child of this window's link. */
function clientProcesses(d) {
  return fs
    .readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        const args = fs.readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0");
        return args.includes("client") && args.includes("--host") && args.includes(d.plan.root);
      } catch {
        return false;
      }
    })
    .map(Number);
}

/** 6. The link cut for more than a minute while the desktop goes on; it comes back by itself. */
async function cut(d, desktop, f, { first, second, received }) {
  const remote = remoteOf(d);
  // Until here the client itself listened on the tailnet address. Now it moves to 127.0.0.1, and
  // the forwarder takes the port the desktop dials (forwarder.cjs).
  const profile = JSON.parse(fs.readFileSync(remote.profile.file, "utf8"));
  const inner = await freePort();
  forwarder = new Forwarder({
    address: profile.client,
    port: profile.port,
    peer: profile.host,
    inner,
    log: (line) => d.log(line),
  });
  const moved = { ...profile, client: "127.0.0.1", host: "127.0.0.1", port: inner };
  fs.writeFileSync(remote.profile.file + ".part", JSON.stringify(moved, null, 2), { mode: 0o600 });
  fs.renameSync(remote.profile.file + ".part", remote.profile.file);
  forwarder.start();
  for (const pid of clientProcesses(d)) process.kill(pid, "SIGTERM");
  await d.until(
    "the link to move to the forwarder",
    () => (view(d)?.state !== "connected" ? true : undefined),
    30_000,
    20,
  );
  await linked(d, "connected", 120_000);
  if (forwarder.passed === 0) throw new Missing("The link came back past the forwarder.");
  await remote.watch.settled(30_000);
  d.log("the link runs through the forwarder");

  // The desktop's own session gets work for longer than the cut: a file every few seconds, and
  // Follow would open each beside the window. It goes off while the session rests, so that no file
  // is on its way to a tab.
  await openSession(d, first);
  await d.press("Follow files", ".session-live-controls label", d.l10n("session.follow"));
  await d.until("Follow files off", () =>
    selected(d, first) && !d.window.following(selected(d, first).session) ? true : undefined,
  );
  await sendMessage(d, first, script.during.prompt);
  await d.until(
    "the desktop's session at work",
    async () => ((await desktop.ask("folder", { path: "cut" })).length > 0 ? true : undefined),
    120_000,
    500,
  );
  await openSession(d, second);
  const pending = selected(d, second).approvals.find((a) => a.id === f.second.approval);
  if (pending?.state !== "pending")
    throw new Missing("The request of the new task was not waiting any more.");

  const cutAt = Date.now();
  forwarder.cut();
  const lost = await d.until(
    "the window to see the link lost",
    () => (["lost", "connecting"].includes(view(d)?.state) ? view(d) : undefined),
    60_000,
    50,
  );
  const seqBefore = remote.watch.highest();
  f.cut = {
    seenLostMs: took(d, "The cut: until the window said Reconnecting", cutAt),
    seqBefore,
    filesDuring: [],
  };
  await shotThemes(d, "remote-reconnecting", [
    d.l10nHead("remote.banner.lost"),
    d.l10n("remote.retryNow"),
    d.l10nHead("remote.marker.lost"),
    d.l10n("session." + lost.state),
    "mark.js new-task",
  ]);
  const card = '.ap-card[data-approval="' + f.second.approval + '"] ';
  f.cut.off = {
    approve: (await d.page.see(card + ".ap-primary", "Approve"))?.off ?? null,
    deny: (await d.page.see(card + ".ap-actions > .ap-secondary", "Deny"))?.off ?? null,
    send: (await d.page.see("form.session-composer .session-send"))?.off ?? null,
  };
  f.cut.statusBar = await d.page.statusBar();
  // The change of road above was a short drop of its own, and its marker is on these frames too.
  f.cut.roadMarker = (await d.page.see('[data-link-marker="back"]'))?.text ?? null;
  if (!f.cut.off.approve || !f.cut.off.deny || !f.cut.off.send)
    d.problem(
      "While desktop does not answer, Approve, Deny or Send is not off: " +
        JSON.stringify(f.cut.off),
    );
  let more = 0;
  while (Date.now() - cutAt < CUT_MS) {
    const state = await desktop.ask("session", { id: first });
    f.cut.filesDuring.push({
      afterMs: Date.now() - cutAt,
      files: (await desktop.ask("folder", { path: "cut" })).length,
    });
    if (view(d)?.state === "connected") throw new Missing("The link came back while it was cut.");
    if (!state.running) {
      // A quick agent is done early: the person at the desktop gives it the next part.
      more += 1;
      await desktop.ask("send", { id: first, text: script.more(more) });
    }
    await sleep(Math.min(5000, Math.max(0, CUT_MS - (Date.now() - cutAt))));
  }
  f.cut.moreWork = more;
  f.cut.attempts = view(d)?.attempt ?? null;
  const seqThere = await desktop.ask("seq");
  const restoredAt = Date.now();
  forwarder.restore();
  await linked(d, "connected", 120_000);
  const backAt = Date.now();
  const back = await d.until(
    "the marker of the return",
    () => (view(d)?.back && view(d).back.at >= restoredAt ? view(d).back : undefined),
    60_000,
    100,
  );
  await remote.watch.settled(60_000);
  const missed = received.filter(
    (e) => e.seq > back.after && e.when >= restoredAt && e.when <= Date.now(),
  );
  Object.assign(f.cut, {
    cutMs: took(d, "The cut itself", cutAt, restoredAt),
    returnedMs: took(d, "The return: until the window was connected again", restoredAt, backAt),
    awayMs: back.awayMs,
    markerSays: back.missed,
    seqThere: seqThere.seq,
    firstMissed: missed[0]?.id ?? null,
    connections: forwarder.passed,
  });
  if (f.cut.cutMs < 60_000) throw new Missing("The link was cut for less than 60 s.");
  if (back.missed === 0) throw new Missing("The desktop did nothing while the link was cut.");
  if (seqThere.seq <= seqBefore)
    throw new Missing("The desktop's journal did not grow while the link was cut.");

  await openSession(d, first);
  if (d.window.following(selected(d, first).session))
    throw new Missing("Follow files was on again after the return.");
  await d.until(
    "the marker of the return on the page",
    () => d.page.scrollTo('[data-link-marker="back"]'),
    20_000,
  );
  await shot(
    d,
    "remote-back-dark",
    [d.l10nHead("remote.marker.back"), "none were lost", d.l10n("session.connected")],
    {
      paint: async () => {
        await d.window.painted();
        await d.page.scrollTo('[data-link-marker="back"]');
      },
    },
  );
  f.cut.marker = (await d.page.see('[data-link-marker="back"]')).text;

  // What waited through the cut is answered after it.
  const still = await approval(d, desktop, second, "mark.js new-task", 30_000);
  f.second.answered = await answer(d, desktop, second, still, "Approve");
  f.second.left = await d.until(
    "the command approved after the return to have run",
    async () =>
      (await desktop.ask("files", { paths: ["marks/new-task.txt"] }))[
        "marks/new-task.txt"
      ]?.text.trim(),
    90_000,
    800,
  );
}

/** 7. Every event of both computers, compared by ID. */
async function compareEvents(d, desktop, f, received) {
  f.sessions = await desktop.ask("stopSessions", {}, 90_000);
  let quiet = await desktop.ask("seq");
  await d.until(
    "the desktop's journal to rest",
    async () => {
      await sleep(3000);
      const now = await desktop.ask("seq");
      const rests = now.seq === quiet.seq;
      quiet = now;
      return rests;
    },
    90_000,
  );
  const kept = remoteOf(d).uncertain();
  const said = d.window.state.selected?.uncertain;
  if (kept || said)
    d.log("sent before the drop: kept " + JSON.stringify(kept) + ", shown " + JSON.stringify(said));
  const there = await desktop.ask(
    "events",
    { sessions: [f.first.session, ...f.run.sessions] },
    120_000,
  );
  f.journal = there.extract;
  const list = reading(there.events);
  await d.until(
    "the laptop's window to hold the desktop's last event",
    () => (Math.max(0, ...received.map((e) => e.seq)) >= list.last ? true : undefined),
    45_000,
  );
  const window = reading(received);
  const folder = f.desktop.workspace;
  const drops = f.drops.length;
  const cli = await d.lemonCli("events", "--host", DESKTOP, "--workspace", folder, "--json");
  if (cli.code !== 0)
    d.problem(
      "lemon events --host desktop --json ended with exit " + cli.code + ": " + cli.stderr.trim(),
    );
  const here = cli.code === 0 ? parse(cli.stdout) : [];
  // The command took the laptop's one channel; the window takes it back, and holds the port while
  // it waits. The next command comes when the window is connected again.
  await linked(d, "connected", 90_000);
  const check = await d.lemonCli("events", "--host", DESKTOP, "--workspace", folder, "--check");
  const again = await desktop.ask("events", {}, 120_000);
  await linked(d, "connected", 90_000);
  f.windowLinkDuringCli = f.drops.slice(drops).map((x) => x.state);
  const laptop = reading(here);
  const plain = ({ received: got, events, twice, updates, disorder, last }) => ({
    received: got,
    events,
    twice,
    updates,
    disorder,
    last,
  });
  const cutEvents = there.events.filter((e) => e.seq > f.cut.seqBefore && e.seq <= f.cut.seqThere);
  const known = new Set(received.map((e) => e.id));
  f.events = {
    desktop: plain(list),
    laptop: plain(laptop),
    window: plain(window),
    restedMeanwhile: reading(again.events).last === list.last,
    laptopAgainstDesktop: { ...compare(list, laptop) },
    windowAgainstDesktop: { ...compare(list, window) },
    checkThere: there.check,
    checkHere: (check.stdout || check.stderr).trim(),
    duringCut: {
      events: cutEvents.length,
      inWindow: cutEvents.filter((e) => known.has(e.id)).length,
    },
    ids: list.events > 0 ? [Math.min(...list.newest.keys()), Math.max(...list.newest.keys())] : [],
  };
  fs.writeFileSync(
    path.join(d.plan.pictures, "events.json"),
    JSON.stringify({ desktop: there.events, laptop: here, window: received }),
  );
  if (!f.events.laptopAgainstDesktop.same)
    d.problem("lemon events on the laptop and on the desktop differ.");
  if (!f.events.windowAgainstDesktop.same)
    d.problem("The events the laptop's window applied differ from the desktop's.");
  if (!/GAPS 0 DUPLICATES 0$/.test(f.events.checkHere))
    d.problem("lemon events --host desktop --check: " + f.events.checkHere);
  if (!/GAPS 0 DUPLICATES 0$/.test(f.events.checkThere))
    d.problem("lemon events --check on the desktop: " + f.events.checkThere);
  if (!f.events.restedMeanwhile)
    d.problem("The desktop's journal moved while the lists were read.");
}

/** 8. LEMON: Unpair desktop here, LEMON: Remove a Paired Laptop… there. */
async function unpair(d, desktop, f) {
  const words = (key, args) => d.l10n(key, args, { webview: false });
  void vscode.commands.executeCommand("lemon.unpairDesktop");
  await d.dialog(
    "the question before unpairing",
    words("remote.unpair.confirm"),
    words("remote.unpair.action"),
  );
  await d.notice("the unpairing", words("remote.unpair.done"));
  const left = await desktop.ask("removeLaptop", { label: f.pairing.label }, 60_000);
  forwarder.stop();
  const hosts = path.join(d.plan.root, "hosts");
  f.unpaired = {
    laptop:
      !fs.existsSync(hosts) ||
      fs.readdirSync(hosts).filter((n) => n.endsWith(".json")).length === 0,
    desktop: left.laptops.length === 0,
  };
  if (!f.unpaired.laptop || !f.unpaired.desktop) d.problem("A pairing was left after unpairing.");
}
