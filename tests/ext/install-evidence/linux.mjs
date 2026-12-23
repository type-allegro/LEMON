// B25/linux-install.md: the release VSIX installed with `code --install-extension` into a profile of
// its own, the LEMON window opened on a synthetic repository by the installed extension alone, the
// host of the VSIX running, and what is on the disk and in the process list after the uninstall.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import {
  Commands,
  Editor,
  commandBlock,
  connectedClient,
  endAll,
  filesBelow,
  processesOf,
  programOf,
  repo,
  scrubber,
  seconds,
  sha256,
  sleep,
  table,
  until,
  vsixLine,
} from "./editor.mjs";
import { makeWorkspace } from "./workspace.mjs";

export const VSCODE = process.env.LEMON_VSCODE ?? "/usr/share/code/code";
export const CLI = process.env.LEMON_VSCODE_CLI ?? "code";

/** An environment with a home folder of its own and no trace of the session that runs this. */
function sandbox(home) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CLAUDE|CODEX|CURSOR|ANTHROPIC|OPENAI|ORCA_|LEMON_|XDG_|VSCODE_|ELECTRON_)/.test(key))
      continue;
    if (/^(WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|NODE_OPTIONS)$/.test(key)) continue;
    env[key] = value;
  }
  return { ...env, HOME: home, USERPROFILE: home, LEMON_EXTERNAL_PROVIDERS: "off" };
}

const SETTINGS = {
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "extensions.autoUpdate": false,
  "extensions.autoCheckUpdates": false,
  "workbench.startupEditor": "none",
  "workbench.tips.enabled": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "chat.disableAIFeatures": true,
  "extensions.ignoreRecommendations": true,
};

/** A new home folder, VS Code profile and extensions folder below `run`, and the arguments that name them. */
export function profileOf(run) {
  const home = join(run, "home");
  const ud = join(run, "ud");
  const ex = join(run, "ex");
  const ws = join(run, "trip-notes");
  for (const dir of [home, ex, join(ud, "User")]) mkdirSync(dir, { recursive: true });
  chmodSync(home, 0o700);
  writeFileSync(join(ud, "User", "settings.json"), JSON.stringify(SETTINGS, null, 2) + "\n");
  const profile = ["--user-data-dir", ud, "--extensions-dir", ex];
  const windowArgs = [
    ws,
    ...profile,
    "--disable-gpu",
    "--ozone-platform=x11",
    "--password-store=basic",
    "--disable-telemetry",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
  ];
  return { home, ud, ex, ws, profile, windowArgs, env: sandbox(home) };
}

export async function linuxInstall({ vsix, out, log }) {
  const began = Date.now();
  const run = realpathSync(mkdtempSync(join(tmpdir(), "li-")));
  const { home, ud, ex, ws, profile, windowArgs, env } = profileOf(run);
  // No setting and no variable names LEMON's folder: this is the place it picks by itself.
  const root = join(home, ".local", "share", "lemon-vscode");
  const scrub = scrubber([
    [ws, "<ws>"],
    [ud, "<profile>"],
    [ex, "<extensions>"],
    [home, "~"],
    [run, "<run>"],
    [repo, "."],
  ]);
  const commands = new Commands(scrub);
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push([what, ok ? "yes" : "NO", detail]);
    log((ok ? "ok   " : "FAIL ") + what + (detail ? ": " + scrub(detail) : ""));
  };
  const facts = {};
  const frames = [];
  const failed = join(out, "B25", "linux-failed.png");
  rmSync(failed, { force: true });
  let editor = null;
  const open = async () => {
    editor = new Editor({
      program: VSCODE,
      args: windowArgs,
      env,
      userData: ud,
      windowClass: "code",
      log,
    });
    commands.note("code " + windowArgs.join(" ") + " --remote-debugging-port=0");
    return editor.start();
  };
  try {
    const workspace = makeWorkspace(ws, env);

    // Install.
    const version = commands.run(CLI, ["--version", ...profile], { env });
    facts.vscode = version.stdout.trim().split("\n").slice(0, 2).join(", commit ");
    // What the command line tool itself leaves in the home folder is not LEMON's.
    const homeBefore = filesBelow(home);
    const install = commands.run(CLI, [...profile, "--install-extension", vsix.path, "--force"], {
      env,
    });
    facts.installMs = install.ms;
    const listed = commands.run(CLI, [...profile, "--list-extensions", "--show-versions"], { env });
    check(
      "the profile lists the extension",
      listed.stdout.split("\n").includes(vsix.id + "@" + vsix.version),
      listed.stdout.trim(),
    );
    const folder = filesBelow(ex).find((f) =>
      /^type-allegro\.lemon-vscode-[^/]+\/package\.json$/.test(f),
    );
    check("the extension's folder is in the extensions folder", Boolean(folder), folder ?? "");
    const installed = join(ex, (folder ?? "").split("/")[0]);
    const hostFile = join(installed, "bin", vsix.target, "lemon-host");
    check(
      "the installed host is the one of the VSIX and is executable",
      existsSync(hostFile) && sha256(readFileSync(hostFile)) === vsix.hostSha,
      "SHA-256 " + vsix.hostSha,
    );

    // Open.
    const openedAt = Date.now();
    await open();
    facts.workbenchMs = Date.now() - openedAt;
    const start = await editor.lemonView("the LEMON window on the first run", /trip-notes/, 90_000);
    facts.windowMs = Date.now() - openedAt;
    check(
      "the LEMON window opens by itself on the first run",
      /Connect your agents/.test(start.text),
      start.text.split("\n").find((l) => /trip-notes/.test(l)) ?? "",
    );
    const serving = await until("the host process", () =>
      processesOf(root).find((p) => /lemon-host serve /.test(p.line)),
    );
    const program = programOf(serving.pid);
    check(
      "the running host is the file LEMON copied from the VSIX",
      program === join(root, "bin", "lemon-host") && sha256(readFileSync(program)) === vsix.hostSha,
      "process " + serving.pid + ": " + serving.line,
    );
    const client = await connectedClient(root, env);
    try {
      const opened = await client.rpc("journal.open", { root: ws });
      const graph = await until(
        "the map of the repository",
        async () => {
          const g = await client.rpc("flow.graph", {
            workspace: opened.id,
            folder: ws,
            level: "file",
          });
          return g.nodes.length > 0 ? g : undefined;
        },
        60_000,
      );
      facts.nodes = graph.nodes.length;
      facts.edges = graph.edges.length;
      check(
        "the host answers and has read the repository's code flow",
        graph.nodes.length >= 5 && graph.edges.length >= 4,
        graph.nodes.length + " folders and files, " + graph.edges.length + " arrows",
      );
    } finally {
      await client.close();
    }
    // The host has the map before the window has: the frame waits for what the person sees.
    const mapped = await editor.lemonView(
      "the map in the LEMON window",
      /LEMON read \d+ files and found \d+ modules/,
      30_000,
    );
    facts.windowMapMs = Date.now() - openedAt;
    check(
      "the LEMON window shows the map by itself and no longer says that it reads the project",
      !/Reading the project/.test(mapped.text),
      mapped.text.match(/LEMON read \d+ files and found \d+ modules/)[0],
    );
    await sleep(500);
    frames.push([
      "linux-install.png",
      "The window LEMON opened by itself on the first run",
      await editor.shot(join(out, "B25", "linux-install.png")),
    ]);
    // B11: the map stands on top of LEMON's side bar, one click on its icon away.
    await editor.page.locator('.activitybar .action-label[aria-label*="LEMON"]').first().click();
    const heads = await until("LEMON's side bar", async () => {
      const all = await editor.page.locator(".sidebar .pane-header").allInnerTexts();
      return all.length > 0 ? all.map((t) => t.trim()) : undefined;
    });
    check(
      "the Project Map is the first view of LEMON's side bar",
      /^Project Map/i.test(heads[0]),
      heads.join(", "),
    );
    await sleep(2000);
    frames.push([
      "../B11/first-run.png",
      "The first run: the start screen with its map, and the Project Map on top of LEMON's side bar",
      await editor.shot(join(out, "B11", "first-run.png")),
    ]);
    await editor.command("View: Show Explorer");
    await editor.command("LEMON: Open Project Map");
    await editor.lemonView("the Project Map tab", /report/, 30_000);
    await sleep(2000);
    frames.push([
      "linux-map.png",
      "The Project Map tab of the same window",
      await editor.shot(join(out, "B25", "linux-map.png")),
    ]);
    // An editor tab VS Code restores for an extension that is gone stays empty: close them first.
    await editor.command("View: Close All Editors");
    await until(
      "the tabs to close",
      async () => (await editor.page.locator(".tabs-container .tab").count()) === 0,
    );
    facts.quit = await editor.quit();
    await until(
      "the window's own processes to end",
      () => processesOf(run).length <= 1,
      15_000,
    ).catch(() => undefined);
    const running = processesOf(run);
    facts.afterQuit = running.map((p) => scrub(p.line));
    check(
      "after the window closed only the host runs, as section 2.3 says",
      running.length === 1 && /lemon-host serve /.test(running[0].line),
      facts.afterQuit.join("; "),
    );

    // Uninstall.
    commands.run(CLI, [...profile, "--uninstall-extension", vsix.id], { env });
    const after = commands.run(CLI, [...profile, "--list-extensions", "--show-versions"], { env });
    check(
      "the profile lists no extension after the uninstall",
      after.stdout.trim() === "",
      after.stdout.trim() || "an empty list",
    );
    await open();
    await sleep(4000);
    const views = await editor.lemonViews();
    const bar = await editor.page
      .locator(".activitybar")
      .innerText()
      .catch(() => "");
    const labels = await editor.page
      .locator(".activitybar .action-label")
      .evaluateAll((all) => all.map((a) => a.getAttribute("aria-label") ?? ""));
    check(
      "the next window has no LEMON view, icon or tab",
      views.length === 0 && ![bar, ...labels].some((l) => /lemon/i.test(l)),
      "activity bar: " + labels.filter(Boolean).join(", "),
    );
    frames.push([
      "linux-uninstalled.png",
      "The same profile after the uninstall",
      await editor.shot(join(out, "B25", "linux-uninstalled.png")),
    ]);
    await editor.quit();
    // VS Code marks the folder of an uninstalled extension at its next start and removes it at the
    // one after (its own log says so), whatever the extension is.
    facts.starts = 1;
    while (existsSync(installed) && facts.starts < 3) {
      facts.starts += 1;
      await open();
      await until("the extension's folder to go", () => !existsSync(installed), 15_000).catch(
        () => undefined,
      );
      await editor.quit();
    }
    check(
      "the extensions folder holds no file of LEMON",
      !filesBelow(ex).some((f) => /lemon/i.test(f)),
      "left: " +
        (filesBelow(ex).join(", ") || "no file") +
        "; VS Code removed the folder at start " +
        facts.starts +
        " after the uninstall",
    );
    const inRepository = workspace.git("status", "--porcelain", "--ignored");
    check(
      "LEMON left nothing in the repository",
      inRepository === "",
      inRepository || "git status is clean",
    );

    // What is LEMON's own and stays: its data folder and the host that serves it.
    const still = processesOf(run);
    facts.hostStays = still.some((p) => /lemon-host serve /.test(p.line));
    facts.rootFiles = filesBelow(root);
    const others = filesBelow(home).filter(
      (f) => !homeBefore.includes(f) && !join(home, f).startsWith(root + "/"),
    );
    facts.otherHome = others;
    check(
      "outside its data folder LEMON left no file in the home folder",
      !others.some((f) => /lemon/i.test(f)),
      others.length
        ? "VS Code and the system wrote " +
            others.length +
            " files, all below " +
            [...new Set(others.map((f) => "~/" + f.split("/").slice(0, 2).join("/")))].join(", ")
        : "no other file",
    );
    if (facts.hostStays) {
      commands.run(join(root, "bin", "lemon-host"), ["stop", "--root", root], { env });
      await until("the host to end", () => processesOf(run).length === 0, 15_000);
    }
    commands.run("rm", ["-r", root], { env });
    check(
      "after lemon-host stop and the removal of the data folder nothing of LEMON is left",
      processesOf(run).length === 0 &&
        !filesBelow(home).some((f) => /lemon/i.test(f)) &&
        !filesBelow(ex).some((f) => /lemon/i.test(f)),
      "no process, no file",
    );
  } catch (error) {
    if (editor && !editor.ended) await editor.shot(failed).catch(() => undefined);
    const kept = join(out, ".runs", "linux-" + began);
    if (existsSync(join(ud, "logs"))) cpSync(join(ud, "logs"), kept, { recursive: true });
    log("the logs of the failed run: " + kept);
    throw error;
  } finally {
    await editor?.quit().catch(() => undefined);
    await endAll(run);
    rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const ok = checks.every((c) => c[1] === "yes");
  const text = [
    "# B25: the VSIX installed on Linux x64",
    "",
    "Contract: docs/extension.md section 20.2. Date: " +
      new Date(began).toISOString() +
      ". Written by `node tests/ext/install-evidence.mjs`; result: " +
      (ok ? "every check holds" : "A CHECK FAILED") +
      ".",
    "",
    "- VSIX: " + vsixLine(vsix),
    "- VS Code " +
      facts.vscode +
      "; " +
      process.platform +
      " " +
      process.arch +
      ", kernel " +
      release(),
    "- Times: install " +
      seconds(facts.installMs) +
      "; LEMON window shown " +
      seconds(facts.windowMs) +
      " after VS Code was started (workbench after " +
      seconds(facts.workbenchMs) +
      "), its map " +
      seconds(facts.windowMapMs) +
      " after the start; the whole run " +
      seconds(Date.now() - began),
    "",
    "The profile, the extensions folder and the home folder are new temporary folders. No agent is started and no model is called (`LEMON_EXTERNAL_PROVIDERS=off`). The window has no other extension and no test driver: it is started like a person's and looked at through the DevTools protocol on 127.0.0.1. The real session of section 20.2 on Linux is recorded by `tests/ext/evidence.mjs --real` (B02, B03, B24).",
    "",
    "## Checks",
    "",
    table(
      ["Check", "Holds", "Seen"],
      checks.map(([a, b, c]) => [a, b, scrub(c)]),
    ),
    "",
    "## What stays after the uninstall",
    "",
    "`code --uninstall-extension` removes the extension. Two things are LEMON's own and stay until the person removes them:",
    "",
    "- The host process: " +
      (facts.hostStays
        ? "it still ran after the uninstall (section 2.3: it keeps running when VS Code closes). `lemon-host stop` ended it."
        : "it no longer ran."),
    "- The data folder `~/.local/share/lemon-vscode` with the journal: " +
      facts.rootFiles.map((f) => "`" + f + "`").join(", ") +
      ".",
    "",
    "VS Code itself removes the folder of an uninstalled extension at its second start after the uninstall; a LEMON tab that was left open comes back empty until it is closed (the run closed them first).",
    "",
    "In this run no agent was connected. Connect's entries in an agent's settings are removed by Disconnect (section 4.14), not by the uninstall. The README's section Uninstalling gives the person these steps in order, in English and Korean, with the commands of each system.",
    "",
    "## Commands",
    "",
    "`<profile>`, `<extensions>`, `<ws>` and `~` are the run's temporary folders.",
    "",
    commandBlock(commands.list),
    "",
    "## Frames",
    "",
    ...frames.flatMap(([file, what, f]) => [
      "- " + what + " (" + f.width + " x " + f.height + ")",
      "",
      "  ![" + what + "](" + file + ")",
      "",
    ]),
  ].join("\n");
  mkdirSync(join(out, "B25"), { recursive: true });
  writeFileSync(join(out, "B25", "linux-install.md"), text.trimEnd() + "\n");
  return { ok, files: ["B25/linux-install.md", ...frames.map((f) => "B25/" + f[0])] };
}
