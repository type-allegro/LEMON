"use strict";
// The person at the desktop: answers the laptop's scenario one command at a time. A command arrives
// as inbox/c<n>.json and its answer goes to outbox/r<n>.json (desktop-runner.mjs carries both). What
// a person does here is done in this VS Code's own window; what only has to be known is read from
// the host's journal and from the files of the repository.
const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { sleep } = require("./base.cjs");
const { extract, parse } = require("./events.cjs");

const LIVE = (state) => state && !["ended", "failed", "interrupted"].includes(state);
const FINAL_RUN = ["approved", "rejected", "cancelled", "superseded"];

const commands = {
  async hello(d) {
    return {
      lemon: d.ext.packageJSON.version,
      vscode: vscode.version,
      agents: d.plan.versions,
      workspace: d.plan.workspace,
      workspaceId: d.wsId,
      system: process.platform + " " + process.arch,
    };
  },

  /** LEMON: Accept a Laptop…: the laptop's code is pasted, the desktop's code is read off. */
  async accept(d, { code }) {
    void vscode.commands.executeCommand("lemon.acceptLaptop");
    await d.quick(
      "the box for the laptop's code",
      d.l10n("remote.accept.code", {}, { webview: false }),
    );
    await d.page.quickType(code);
    const label = await d.quick(
      "the laptop's name",
      d.l10n("remote.accept.label", {}, { webview: false }),
    );
    await d.page.quickType(null);
    const shown = await d.quick("the desktop's code", "lemonh1");
    // Read off and closed: Enter would copy it into the clipboard of the person at this computer.
    await d.page.quickType(null, "Escape");
    d.log("accepted a laptop named " + label.value);
    return {
      code: shown.value,
      label: label.value,
      fingerprint: /[0-9A-F]{4}(-[0-9A-F]{4}){3}/.exec(shown.text)?.[0] ?? null,
    };
  },

  async paired(d) {
    const { stdout } = await require("./base.cjs").exec(
      path.join(d.plan.root, "bin", process.platform === "win32" ? "lemon-host.exe" : "lemon-host"),
      ["pair", "list", "--root", d.plan.root, "--json"],
      { windowsHide: true },
    );
    const list = JSON.parse(stdout.trim().split("\n").at(-1));
    return { fingerprint: list.self.fingerprint, laptops: list.clients.map((c) => c.label) };
  },

  /** LEMON: Remove a Paired Laptop…: the laptop is picked from the list. */
  async removeLaptop(d, { label }) {
    void vscode.commands.executeCommand("lemon.removeLaptop");
    await d.quick("the list of laptops", label);
    await d.page.quickType(null);
    await d.notice("the removal", d.l10n("remote.remove.done", { label }, { webview: false }));
    return commands.paired(d);
  },

  /** The stand-in scenarios of the next agents to start; nothing with real agents. */
  async standins(d, { claude, codex }) {
    if (claude) d.standIn("claude", claude);
    if (codex) d.standIn("codex", codex);
    return true;
  },

  /** A task started by the person at the desktop, in the desktop's own window. */
  async startTask(d, { tool, prompt }) {
    await d.openWindow();
    const known = new Set((await sessionsOf(d)).map((s) => s.id));
    await d.window.key("newTask");
    await d.compose({ host: "local", tool, prompt });
    const session = await d.until(
      "the started session",
      async () =>
        (await sessionsOf(d)).find(
          (s) => !known.has(s.id) && s.tool === tool && s.origin === "driven",
        ),
      45_000,
      300,
    );
    return { session: session.id, title: session.title, tools: session.process?.tools ?? null };
  },

  async session(d, { id }) {
    const detail = await d.rpc("journal.session", { workspace: d.wsId, id, limit: 5000 });
    return {
      id,
      title: detail.session.title,
      model: detail.session.model,
      state: detail.session.process?.state ?? detail.session.state,
      origin: detail.session.origin,
      approvals: detail.approvals.map((a) => ({
        id: a.id,
        command: a.detail.command ?? "",
        state: a.state,
        decision: a.decision,
        decidedBy: a.decidedBy,
        requested: a.requested,
        decided: a.decided,
      })),
      prompts: detail.events
        .filter((e) => e.detail.kind === "prompt")
        .map((e) => ({ id: e.id, at: e.at, text: e.detail.text, via: e.detail.via })),
      running: detail.episodes.some((e) => e.state === "running"),
      events: detail.events.length,
    };
  },

  async sessions(d) {
    return (await sessionsOf(d)).map((s) => ({
      id: s.id,
      tool: s.tool,
      model: s.model,
      origin: s.origin,
      state: s.process?.state ?? s.state,
      run: s.run ?? null,
    }));
  },

  async send(d, { id, text }) {
    return d.rpc("session.send", { session: id, text, change: "remote-real-" + Date.now() });
  },

  /** Files of the repository: whether they are there, what they hold, when they were written. */
  async files(d, { paths }) {
    return Object.fromEntries(
      paths.map((rel) => {
        const file = path.join(d.plan.workspace, ...rel.split("/"));
        if (!fs.existsSync(file)) return [rel, null];
        const stat = fs.statSync(file);
        return [
          rel,
          {
            sha256: d.hash(file),
            written: stat.mtimeMs,
            text: fs.readFileSync(file, "utf8").slice(0, 2000),
          },
        ];
      }),
    );
  },

  async folder(d, { path: rel }) {
    const folder = path.join(d.plan.workspace, ...rel.split("/"));
    return fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [];
  },

  /** Whether the stand-in agent itself read this text on its input (its log has every line). */
  async standinRead(d, { text }) {
    if (!d.plan.standins) return null;
    return fs
      .readFileSync(d.plan.standins.log, "utf8")
      .split("\n")
      .some((line) => line.includes('"kind":"in"') && line.includes(text));
  },

  async run(d, { id }) {
    const run = await d.rpc("coderun.show", { run: id });
    const events = [];
    for (let after = 0; ;) {
      const page = await d.rpc("coderun.events", { run: id, after, limit: 1000 });
      events.push(...page.events);
      if (!page.more || page.events.length === 0) break;
      after = page.events.at(-1).seq;
    }
    return {
      state: run.state,
      applied: run.applied ?? null,
      events: events.map((e) => ({ seq: e.seq, at: e.at, kind: e.kind })),
    };
  },

  /** How far the journal is, without reading it. */
  async seq(d) {
    return { seq: (await d.rpc("journal.status")).seq, at: Date.now() };
  },

  /** lemon events --json and --check, on this computer, and what it says of these sessions. */
  async events(d, { sessions = [] }) {
    const list = await d.lemonCli("events", "--workspace", d.plan.workspace, "--json");
    if (list.code !== 0) throw new Error(list.stderr);
    // For the logs of the run: what each event says. The comparison needs the numbers alone.
    fs.writeFileSync(path.join(d.plan.pictures, "events.jsonl"), list.stdout);
    const check = await d.lemonCli("events", "--workspace", d.plan.workspace, "--check");
    return {
      events: parse(list.stdout),
      check: (check.stdout || check.stderr).trim(),
      extract: extract(list.stdout, sessions),
    };
  },

  /** Ends the sessions and Runs this scenario started. */
  async stopSessions(d) {
    await stopAll(d);
    return commands.sessions(d);
  },

  async picture(d, { name }) {
    const file = path.join(d.plan.pictures, name + ".png");
    fs.writeFileSync(file, await d.page.picture());
    d.files.push(file);
    return true;
  },
};

async function sessionsOf(d) {
  return (await d.rpc("journal.sessions", { workspace: d.wsId, limit: 500 })).sessions;
}

async function stopAll(d) {
  const { runs } = await d.rpc("coderun.list", { workspace: d.wsId, limit: 50 });
  for (const run of runs.filter((r) => !FINAL_RUN.includes(r.state)))
    await d
      .rpc("coderun.cancel", { run: run.id, command: "remote-real-cancel-" + run.id })
      .catch((error) => d.log("cancel Run " + run.number + ": " + error.message));
  const live = async () =>
    (await sessionsOf(d)).filter((s) => s.origin === "driven" && LIVE(s.process?.state));
  for (const session of await live())
    await d
      .rpc("session.stop", { session: session.id, change: "remote-real-stop-" + session.id })
      .catch((error) => d.log("stop session " + session.id + ": " + error.message));
  await d.until("every session to end", async () => (await live()).length === 0, 45_000, 500);
}

exports.run = async (d) => {
  await d.openWindow();
  fs.writeFileSync(d.plan.ready, "ready");
  for (let n = 1; ; n += 1) {
    const inbox = path.join(d.plan.inbox, "c" + n + ".json");
    // desktop-runner.mjs ends this window when the laptop is gone, so the wait itself has no end.
    while (!fs.existsSync(inbox)) await sleep(80);
    const { command, args } = JSON.parse(fs.readFileSync(inbox, "utf8"));
    fs.rmSync(inbox, { force: true });
    let reply;
    try {
      if (command === "quit") {
        await stopAll(d).catch((error) => d.log("stopping: " + error.message));
        reply = { value: true };
      } else reply = { value: await commands[command](d, args) };
      d.log("did " + command);
    } catch (error) {
      reply = { error: error instanceof Error ? error.message : String(error) };
      d.log("could not " + command + ": " + reply.error);
      if (command !== "picture")
        await commands.picture(d, { name: "failed-" + n + "-" + command }).catch(() => undefined);
    }
    const outbox = path.join(d.plan.outbox, "r" + n + ".json");
    fs.writeFileSync(outbox + ".part", JSON.stringify(reply));
    fs.renameSync(outbox + ".part", outbox);
    if (command === "quit") return;
  }
};
