// One run of tests/ext/cursor-editor.mjs: install, the LEMON window and the map, Connect Cursor, one
// chat (--real), what LEMON recorded of it, Disconnect, quit, and the profile as it was.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Commands,
  connectedClient,
  endAll,
  processesOf,
  programOf,
  scrubber,
  seconds,
  sha256,
  signal,
  sleep,
  until,
} from "../install-evidence/editor.mjs";
import { makeWorkspace } from "../install-evidence/workspace.mjs";
import { writeEvidence, writeTokens } from "./evidence.mjs";
import {
  CLI,
  CURSOR,
  HOME,
  blindWatcher,
  guardProfile,
  hookLog,
  personsCursor,
  shown,
} from "./profile.mjs";
import { CursorWindow, packHelper } from "./window.mjs";

const TARGET = "src/format/distance.js";
export const PROMPT =
  "Make kilometers() in " +
  TARGET +
  ' return "0 km" for 0 meters. Then run npm test and tell me the result in one sentence.';
/** How long one short chat may take. */
const CHAT_MS = 300_000;
/** The tools of LEMON's own server, as Cursor's hooks name them. */
const OWN_TOOL =
  /^MCP:(report_step|note_assumption|ask_decision|get_decisions|get_code_flow|impact_of|recent_changes|why_line)$/;
/** How long LEMON may take to have read what Cursor wrote about the chat. */
const TRANSCRIPT_MS = 120_000;
const SESSION_TAB = "lemon.session";
const MAP_TAB = "lemon.mapPanel";

/**
 * Waits until LEMON has read every line of Cursor's transcript of `session` and the file has not
 * grown for 5 s: Cursor writes it when the chat has ended, after the last hook, and LEMON looks at
 * the transcript of an idle session less often. A session taken before that lacks what the
 * transcript adds, so a doubled turn would go unseen. Null when it takes longer than TRANSCRIPT_MS.
 */
async function transcriptRead(client, session) {
  const began = Date.now();
  let last = -1;
  let since = began;
  while (Date.now() - began < TRANSCRIPT_MS) {
    const { transcripts } = await client.rpc("transcript.status", {});
    const own = transcripts.find((t) => t.session === session);
    const lines =
      own && existsSync(own.path) ? readFileSync(own.path, "utf8").split("\n").length - 1 : 0;
    if (lines !== last || own?.lines !== lines) [last, since] = [lines, Date.now()];
    else if (lines > 0 && Date.now() - since >= 5000) return { lines, ms: since - began };
    await sleep(500);
  }
  return null;
}

/** Cursor's environment: the person's, without what belongs to the agent or runner that runs this. */
function cursorEnv(extra) {
  const drop =
    /^(CLAUDE|CODEX|AI_AGENT|ORCA_|LEMON_|VSCODE_|ELECTRON_|NODE_OPTIONS$|npm_|WAYLAND_DISPLAY$)/;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !drop.test(name)));
  // The session bus and the desktop's name stay: the keyring that opens the sign-in needs them.
  return { ...env, XDG_SESSION_TYPE: "x11", ...extra };
}

/** The folder a process works in. */
function folderOf(pid) {
  try {
    return readlinkSync("/proc/" + pid + "/cwd");
  } catch {
    return "a folder of a process that ended";
  }
}

const hashOf = (path) => (existsSync(path) ? sha256(readFileSync(path)) : null);
const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** The line numbers a unified diff without context adds. */
export function addedLines(diff) {
  const out = [];
  for (const m of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))
    for (let i = 0; i < Number(m[2] ?? 1); i += 1) out.push(Number(m[1]) + i);
  return out;
}

export async function cursorEditor({ vsix, out, real, log }) {
  const began = Date.now();
  const folder = join(out, "B23");
  const run = realpathSync(mkdtempSync(join(tmpdir(), "lc-")));
  const [root, ex, ws] = ["root", "ex", "trip-notes"].map((name) => join(run, name));
  for (const dir of [root, ex]) mkdirSync(dir, { mode: 0o700 });
  const scrub = scrubber([
    [ws, "<ws>"],
    [ex, "<extensions>"],
    [root, "<lemon>"],
    [run, "<run>"],
    [HOME, "~"],
  ]);
  const commands = new Commands(scrub);
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push([what, ok ? "yes" : "NO", scrub(detail)]);
    log((ok ? "ok   " : "FAIL ") + what + (detail ? ": " + scrub(detail) : ""));
  };
  const facts = { began, real };
  const frames = [];
  const files = [];
  /** Saves a frame; `tab` for one that shows a tab of LEMON, which has to be drawn. */
  const frame = async (name, what, tab = true) => {
    if (tab) {
      const ms = await cursor.drawn();
      check(
        "LEMON has drawn its tab before the frame " + name,
        ms !== null,
        ms === null ? "it still loads after 60 s" : "after " + seconds(ms),
      );
    }
    frames.push([name, what, await cursor.shot(join(folder, name))]);
    files.push(join("B23", name));
  };
  const env = cursorEnv({ LEMON_ROOT: root, LEMON_CURSOR_BOX: join(run, "box") });
  const stop = () => {
    // Synchronous: it also runs while the process ends.
    signal(processesOf(run), "SIGTERM");
    for (let i = 0; i < 50 && processesOf(run).length > 0; i += 1)
      execFileSync("sleep", ["0.2"], { stdio: "ignore" });
    signal(processesOf(run), "SIGKILL");
  };
  const guard = guardProfile({ run, log, stop });
  let cursor = null;
  let client = null;
  let failure = null;
  try {
    const { git } = makeWorkspace(ws, env);

    // Install, into the run's own extensions folder.
    const profile = ["--extensions-dir", ex];
    facts.cursor = commands
      .run(CLI, ["--version"], { env })
      .stdout.trim()
      .split("\n")
      .slice(0, 2)
      .join(", commit ");
    commands.run(CLI, [...profile, "--install-extension", vsix.path, "--force"], { env });
    const helper = packHelper(run);
    commands.run(CLI, [...profile, "--install-extension", helper, "--force"], { env });
    const listed = commands.run(CLI, [...profile, "--list-extensions", "--show-versions"], { env });
    check(
      "Cursor lists the extension",
      listed.stdout.split("\n").includes(vsix.id + "@" + vsix.version),
      listed.stdout.trim().split("\n").join(", "),
    );

    // The window.
    const windowArgs = [
      ws,
      ...profile,
      ...["--new-window", "--disable-gpu", "--ozone-platform=x11"],
      ...["--skip-release-notes", "--disable-workspace-trust"],
    ];
    commands.note("cursor " + windowArgs.join(" "));
    cursor = new CursorWindow({ args: windowArgs, env, run, box: env.LEMON_CURSOR_BOX, log });
    await cursor.start();
    facts.windowMs = Date.now() - began;
    facts.about = cursor.about;
    await cursor.command("lemon.openSessionWindow");
    await cursor.tab(SESSION_TAB);
    check(
      "the LEMON window opens in Cursor",
      cursor.about.lemon === true,
      cursor.about.app + " with VS Code " + cursor.about.vscode + "; LEMON is active",
    );
    const serving = await until("the host process", () =>
      processesOf(root).find((p) => /lemon-host serve /.test(p.line)),
    );
    const program = programOf(serving.pid);
    check(
      "the running host is the one of the VSIX",
      program === join(root, "bin", "lemon-host") && hashOf(program) === vsix.hostSha,
      serving.line,
    );
    client = await connectedClient(root, env);
    const workspace = (await client.rpc("journal.open", { root: ws })).id;
    const graph = await until(
      "the map of the repository",
      async () => {
        const g = await client.rpc("flow.graph", { workspace, folder: ws, level: "file" });
        return g.nodes.length > 0 ? g : undefined;
      },
      60_000,
    );
    await sleep(1500);
    await cursor.command("notifications.clearAll");
    await frame("cursor-window.png", "The LEMON window in Cursor");
    await cursor.command("lemon.openMap");
    await cursor.tab(MAP_TAB);
    await sleep(1500);
    await frame("cursor-map.png", "The Project Map of the same repository in Cursor");
    check(
      "the map shows the workspace",
      graph.nodes.some((n) => JSON.stringify(n).includes(TARGET)) && graph.edges.length >= 4,
      graph.nodes.length + " folders and files, " + graph.edges.length + " arrows",
    );
    const all = await cursor.ask("commands");
    facts.commands = all.filter((c) => c.startsWith("lemon.")).length;
    facts.moveToNewWindow = all.includes("workbench.action.moveEditorToNewWindow");
    check(
      "EX10: Cursor has workbench.action.moveEditorToNewWindow",
      facts.moveToNewWindow,
      facts.commands + " LEMON commands are registered beside it",
    );

    // Connect.
    const connected = [
      join(CURSOR, "hooks.json"),
      join(CURSOR, "mcp.json"),
      join(CURSOR, "cli-config.json"),
      join(ws, ".cursor", "rules", "lemon.mdc"),
      join(ws, ".git", "info", "exclude"),
    ];
    const hashes = new Map(connected.map((path) => [path, { before: hashOf(path) }]));
    const connectAt = Date.now();
    await cursor.command("lemon.connectCursor");
    for (const path of connected) hashes.get(path).connected = hashOf(path);
    const hooks = Object.entries(json(connected[0])?.hooks ?? {}).filter(([, list]) =>
      list.some((h) => h.command.includes(root) && h.command.includes("--source cursor")),
    );
    const mcp = json(connected[1])?.mcpServers?.lemon;
    const allowed = json(connected[2])?.permissions?.allow?.includes("Mcp(lemon:*)") === true;
    check(
      "Connect Cursor writes the hooks, the MCP server, its permission and the rule",
      hooks.length === 9 &&
        mcp?.command === join(root, "bin", "lemon-host") &&
        allowed &&
        existsSync(connected[3]) &&
        readFileSync(connected[4], "utf8").includes("/.cursor/rules/lemon.mdc"),
      hooks.length + " hooks: " + hooks.map(([name]) => name).join(", "),
    );
    void cursor.ask("run", { command: "lemon.connectAgent", wait: false });
    await sleep(1500);
    await frame("cursor-connect.png", "LEMON: Connect an Agent… after Connect Cursor");
    cursor.key("Escape");

    // Cursor loads the hooks when it sees the file. Where the system lets it watch no more folders
    // it cannot see it, and the person reloads the window.
    const loaded = () => hookLog(connectAt).loaded.some((l) => l.count === 9);
    facts.reload = await until("Cursor to load the hooks", loaded, 15_000, 500).then(
      () => null,
      () => (blindWatcher(began) ? "inotify" : "unseen"),
    );
    if (facts.reload) {
      await cursor.command("lemon.openSessionWindow");
      await cursor.tab(SESSION_TAB);
      await cursor.reload();
      await until("Cursor to load the hooks", loaded, 30_000, 500).catch(() => undefined);
    }
    check(
      "Cursor has loaded LEMON's nine hooks",
      loaded(),
      facts.reload === null
        ? "by itself, after Connect wrote them"
        : facts.reload === "inotify"
          ? "after a reload of the window: the system's inotify limit let Cursor watch no folder"
          : "after a reload of the window: Cursor did not see the new file by itself",
    );
    await cursor.command("lemon.openSessionWindow");
    await cursor.tab(SESSION_TAB);

    if (real) await chat();

    // Open in New Window, the command EX10 is about.
    const before = cursor.windows().length;
    await cursor.command("lemon.openSessionWindowInNewWindow");
    const after = await until(
      "the second window",
      () => (cursor.windows().length > before ? cursor.windows().length : undefined),
      20_000,
    ).catch(() => before);
    await sleep(2500);
    await frame("cursor-new-window.png", "LEMON: Open Session Window in New Window");
    check(
      "LEMON opens its window in a new Cursor window",
      after === before + 1,
      before + " window before, " + after + " after",
    );

    // Disconnect.
    await cursor.command("lemon.disconnectCursor");
    for (const path of connected) hashes.get(path).after = hashOf(path);
    facts.hashes = [...hashes].map(([path, h]) => ({ path: scrub(shown(path)), ...h }));
    const left = connected.filter(
      (path) => existsSync(path) && /lemon/i.test(readFileSync(path, "utf8")),
    );
    const same = [...hashes].filter(([, h]) => h.before === h.after).length;
    check(
      "Disconnect Cursor takes LEMON's entries out again",
      left.length === 0,
      same + " of " + connected.length + " files have the bytes they had before Connect",
    );

    async function chat() {
      facts.model = "the one the person's Cursor has chosen";
      const chatAt = Date.now();
      await cursor.command("composer.newAgentChat");
      await sleep(1500);
      await cursor.command("composer.focusComposer");
      await sleep(500);
      cursor.type(PROMPT);
      await sleep(800);
      await frame("cursor-prompt.png", "The instruction in Cursor's own agent, before it is sent");
      const sentAt = Date.now();
      cursor.key("Return");
      log("sent: " + PROMPT);
      const sessions = async () =>
        (await client.rpc("journal.sessions", { workspace, limit: 50 })).sessions;
      const first = await until(
        "the chat in LEMON's list",
        async () => (await sessions())[0],
        60_000,
      );
      facts.seenMs = Date.now() - sentAt;
      log("LEMON lists session " + first.id + " after " + seconds(facts.seenMs));
      await until(
        "the chat to end",
        async () => (await sessions()).every((s) => s.state === "idle" || s.state === "ended"),
        CHAT_MS,
        500,
      );
      facts.chatMs = Date.now() - sentAt;
      facts.transcript = await transcriptRead(client, first.id);
      const list = await sessions();
      const detail = await client.rpc("journal.session", {
        workspace,
        id: first.id,
        limit: 2000,
      });
      facts.detail = detail;
      const session = detail.session;
      facts.model = session.model ?? facts.model;
      writeFileSync(
        join(folder, "cursor-session.json"),
        scrub(JSON.stringify({ sessions: list, ...detail }, null, 2)) + "\n",
      );
      files.push("B23/cursor-session.json");
      const of = (kind) => detail.events.filter((e) => e.detail.kind === kind);
      const prompt = of("prompt");
      const edits = of("edit");
      const tests = of("command").filter((e) => /npm (run )?test/.test(e.detail.command));
      const text = readFileSync(join(ws, TARGET), "utf8");
      const diff = git("diff", "--unified=0", "--", TARGET);
      facts.diff = git("diff", "--", TARGET);
      const status = git("status", "--porcelain", "--untracked-files=all", "--ignored");
      facts.newFiles = [...status.matchAll(/^(?:\?\?|!!) (.+)$/gm)].map((m) => m[1]);
      const lines = addedLines(diff);
      const blame = await client.rpc("journal.blame", {
        workspace,
        tree: session.tree,
        path: TARGET,
        text,
      });
      facts.blame = lines.map((line) => ({
        line,
        text: text.split("\n")[line - 1],
        ...blame.ranges.find((r) => r.start <= line && line <= r.end),
      }));
      const logged = hookLog(chatAt);
      facts.hooks = logged.ran;
      facts.tokens = logged.tokens;
      // Where Cursor started LEMON's MCP server, and what that made LEMON open.
      facts.mcpFolders = processesOf(run)
        .filter((p) => /\/lemon-host mcp /.test(p.line))
        .map((p) => scrub(shown(folderOf(p.pid))));
      const known = (await client.rpc("journal.workspaces")).workspaces;
      facts.workspaces = known.map((w) => scrub(shown(w.root)));

      check(
        "the chat is one session of Cursor in LEMON's list, named by its instruction",
        list.length === 1 &&
          session.tool === "cursor" &&
          session.actor === "cursor" &&
          PROMPT.startsWith(session.title.replace(/…$/, "").trimEnd()),
        "session " +
          session.id +
          " (" +
          session.tool +
          ", " +
          session.model +
          "): " +
          session.title,
      );
      // Cursor reuses an empty chat that is open already, and such a chat has no sessionStart when the
      // hooks were loaded after it (section 4.6).
      check(
        "Cursor ran LEMON's handlers through the whole chat",
        ["beforeSubmitPrompt", "preToolUse", "afterFileEdit", "postToolUse"]
          .concat(["afterAgentResponse", "stop"])
          .every((step) => facts.hooks[step] > 0),
        Object.entries(facts.hooks)
          .map(([step, n]) => step + " " + n)
          .join(", ") +
          (facts.hooks.sessionStart ? "" : "; no sessionStart: the empty chat was open before"),
      );
      check(
        "LEMON worked in the repository: it is the only workspace LEMON opened",
        facts.workspaces.length === 1 && known[0].root === ws,
        facts.workspaces.join(", ") +
          "; LEMON's MCP server runs in " +
          (facts.mcpFolders.join(", ") || "no folder: Cursor started none"),
      );
      const own = of("tool").filter((e) => OWN_TOOL.test(e.detail.name));
      const refused = own.filter((e) => e.detail.failed);
      const reported = detail.steps.filter((s) => s.source === "report_step");
      facts.tools = {
        called: own.map((e) => e.detail.name),
        refused: refused.map((e) => e.summary),
      };
      check(
        "LEMON's tools answered every call of the agent, and what it reported is among the steps",
        own.length > 0 &&
          refused.length === 0 &&
          (reported.length > 0 || !facts.tools.called.includes("MCP:report_step")),
        facts.tools.called.join(", ") +
          "; refused: " +
          (facts.tools.refused.join("; ") || "none") +
          "; steps it reported: " +
          reported.length,
      );
      check(
        "LEMON read Cursor's own transcript of the chat to its end, so what follows is all it records",
        Boolean(facts.transcript),
        facts.transcript
          ? facts.transcript.lines +
              " lines, " +
              seconds(facts.transcript.ms) +
              " after the chat ended"
          : "not within " + seconds(TRANSCRIPT_MS),
      );
      const replies = of("message").map((e) => e.detail.text ?? e.summary);
      check(
        "the instruction and the reply are there once",
        prompt.length === 1 &&
          prompt[0].detail.text === PROMPT &&
          replies.length >= 1 &&
          new Set(replies).size === replies.length,
        prompt.length +
          " instruction, " +
          replies.length +
          " messages, " +
          (replies.length - new Set(replies).size) +
          " of them again",
      );
      check(
        "the session has steps",
        detail.steps.length > 0,
        detail.steps.map((s) => s.kind + " (" + s.source + "): " + s.text).join("; "),
      );
      check(
        "the file it changed is there, once",
        edits.length === 1 && edits[0].detail.path === TARGET && lines.length > 0,
        edits.map((e) => e.summary).join("; "),
      );
      check(
        "the command it ran is there with its result",
        tests.length === 1 && tests[0].detail.exitCode === 0,
        tests.map((e) => e.summary + ", exit " + e.detail.exitCode).join("; "),
      );
      check(
        "every line of the edit is credited to Cursor",
        facts.blame.length > 0 &&
          facts.blame.every(
            (b) => b.actor === "cursor" && b.session === session.id && !b.unattributed,
          ),
        facts.blame
          .map((b) => "line " + b.line + ": " + b.actor + ", " + b.confidence?.level)
          .join("; "),
      );
      await cursor.command("notifications.clearAll");
      await cursor.command("lemon.openSessionWindow");
      await cursor.tab(SESSION_TAB);
      await sleep(1500);
      await frame("cursor-session.png", "The chat in Cursor and the session in LEMON's window");
      // B17: the counts the stop hook of an interactive turn carries, and what LEMON made of them.
      // Without Cursor's own chat beside it the window has the room to show them. The chat is open
      // here, and Cursor has no command that only closes it.
      const told = facts.tokens.stop ?? facts.tokens.afterAgentResponse;
      const u = session.usage;
      check(
        "LEMON shows the tokens the hooks of the turn carried",
        Boolean(told) &&
          u.reported &&
          u.output === told.output_tokens &&
          u.cacheRead === told.cache_read_tokens &&
          u.cacheWrite === told.cache_write_tokens &&
          u.input === told.input_tokens - told.cache_read_tokens - told.cache_write_tokens,
        "hook " + JSON.stringify(told ?? null) + ", LEMON " + JSON.stringify(u),
      );
      mkdirSync(join(out, "B17"), { recursive: true });
      await cursor.command("workbench.action.toggleAuxiliaryBar");
      await cursor.command("lemon.openSessionWindow");
      await cursor.tab(SESSION_TAB);
      await sleep(1500);
      await frame("../B17/cursor-interactive.png", "The tokens of the turn in LEMON's window");
      await cursor.ask("open", { file: join(ws, TARGET), line: lines[0] - 1 });
      const lens = await until(
        "the credit above the changed line",
        async () =>
          (await cursor.ask("lenses", { file: join(ws, TARGET) })).find(
            (l) => l.line === lines[0] && /\bCursor\b/.test(l.title),
          ),
        60_000,
        1000,
      ).catch(() => null);
      check(
        "the editor names Cursor above the changed line",
        lens !== null,
        lens ? lens.title.replace(/\$\([^)]*\)\s*/g, "") : "nothing after 60 s",
      );
      await sleep(1000);
      await frame("cursor-credit.png", "The changed line in the editor, credited to Cursor", false);
      await cursor.command("lemon.openMap");
      await cursor.tab(MAP_TAB);
      await sleep(2000);
      await frame("cursor-path.png", "The path of the chat on the Project Map");
    }
  } catch (error) {
    failure = error;
    log("FAIL " + (error.stack ?? error));
    if (cursor && !cursor.ended)
      await cursor.shot(join(folder, "cursor-failed.png")).catch(() => undefined);
    const kept = join(out, ".runs", "cursor-" + began);
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, "cursor.log"), scrub((cursor?.lines ?? []).join("\n")) + "\n");
    for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm"])
      if (existsSync(join(root, name))) cpSync(join(root, name), join(kept, name));
    log("what the failed run left to look at: " + kept);
  } finally {
    await client?.close();
    facts.quit = await cursor?.quit();
    facts.ended = (await endAll(run)).map((p) => scrub(p.line));
    facts.restore = guard.restore();
    rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  facts.settings = guard.settings.manifest.entries.map((e) => ({
    path: shown(e.path),
    before: e.sha256,
    after: e.kind === "file" ? hashOf(e.path) : e.sha256,
  }));
  check(
    "the person's Cursor settings are as they were, byte for byte",
    facts.restore.ok && facts.settings.every((s) => s.before === s.after),
    facts.settings.length + " files compared by SHA-256",
  );
  const alive = [...processesOf(run).map((p) => p.line), ...personsCursor().map(String)];
  check("no process of the run is left", alive.length === 0, alive.join("; ") || "none");
  const ok = failure === null && checks.every((c) => c[1] === "yes");
  if (failure) checks.push(["the run reached its end", "NO", scrub(failure.message)]);
  writeEvidence(join(folder, "cursor.md"), {
    vsix,
    facts,
    checks,
    frames,
    commands: commands.list,
    ok,
    scrub,
  });
  files.unshift("B23/cursor.md");
  if (facts.detail && facts.tokens) {
    writeTokens(join(out, "B17", "cursor-interactive.md"), { vsix, facts, ok });
    files.push("B17/cursor-interactive.md");
  }
  return { ok, files };
}
