// Item 1: a standalone app, following INSTALL.md word by word.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import {
  Item,
  appProcesses,
  boxProcesses,
  delay,
  filesUnder,
  hostServes,
  launch,
  pressKey,
  powershell,
  quit,
  result,
  sha256File,
  snapshot,
  sockets,
  unpack,
  waitFor,
} from "./lib.mjs";
import {
  addNode,
  card,
  menu,
  newProject,
  openProject,
  renameInInspector,
  selectCard,
} from "./ui.mjs";

/** What LEMON could leave on the system outside its folders: registry keys, menus, folders. */
export function systemTraces() {
  const run = powershell(
    "$o = [ordered]@{}; " +
      "$o.software = @(Get-ChildItem HKCU:\\Software -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName }); " +
      "$o.classes = @(Get-ChildItem HKCU:\\Software\\Classes -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match 'lemon' } | ForEach-Object { $_.PSChildName }); " +
      "$o.run = @((Get-ItemProperty HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run -ErrorAction SilentlyContinue).PSObject.Properties | ForEach-Object { $_.Name }); " +
      "$o.uninstall = @(Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName }); " +
      "$o.programs = @(Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('Programs')) -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }); " +
      "$o.desktop = @(Get-ChildItem -LiteralPath ([Environment]::GetFolderPath('Desktop')) -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'lemon' } | ForEach-Object { $_.Name }); " +
      "$o.folders = @(foreach ($f in @([Environment]::GetFolderPath('ApplicationData'), [Environment]::GetFolderPath('LocalApplicationData'))) { Get-ChildItem -LiteralPath $f -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(lemon|lemon-ade|electron)$' } | ForEach-Object { $_.FullName + ' ' + $_.LastWriteTimeUtc.Ticks } }); " +
      "$o.services = @(Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'lemon' } | ForEach-Object { $_.Name }); " +
      "ConvertTo-Json -Compress $o",
  );
  try {
    return JSON.parse(run.out);
  } catch {
    return { error: run.err.slice(0, 200) };
  }
}
function traceDiff(a, b) {
  const out = {};
  for (const key of Object.keys(b)) {
    const before = new Set(a[key] ?? []);
    const added = (b[key] ?? []).filter((x) => !before.has(x));
    if (added.length) out[key] = added;
  }
  return out;
}

/** Hashes of every packaged file named in lemon-build.json that differ from the files. */
function manifestProblems(stage, manifest) {
  const bad = [];
  for (const [file, expected] of Object.entries(manifest.sha256)) {
    const path = join(stage, file);
    if (!existsSync(path)) bad.push(file + " missing");
    else if (sha256File(path) !== expected) bad.push(file + " differs");
  }
  return bad;
}

export async function item1(ctx) {
  const it = new Item(1, "A standalone app");
  const { archive, box, repo, base } = ctx;
  const traces0 = systemTraces();

  // ---- Check the download: INSTALL.md, Windows (PowerShell) Get-FileHash --------------------
  const stated = readFileSync(archive + ".sha256", "utf8")
    .trim()
    .split(/\s+/)[0];
  const hashed = powershell("(Get-FileHash -LiteralPath $env:AUDIT_ZIP -Algorithm SHA256).Hash", {
    AUDIT_ZIP: archive,
  }).out.trim();
  it.check(
    "Get-FileHash of the zip equals its .sha256 file",
    hashed.toLowerCase() === stated,
    stated,
    hashed.toLowerCase(),
  );

  // ---- The unpacked folder ------------------------------------------------------------------
  const m = box.manifest;
  it.check(
    "lemon-build.json names the audited commit, unmodified, release host",
    m.commit === base && m.modified === false && m.hostBuild === "release",
    { commit: base, modified: false, hostBuild: "release" },
    { commit: m.commit, modified: m.modified, hostBuild: m.hostBuild },
  );
  const bad = manifestProblems(box.stage, m);
  it.check(
    "every file named in lemon-build.json has the stated SHA-256",
    bad.length === 0,
    [],
    bad.slice(0, 5),
  );
  const guide = join(box.stage, "INSTALL.md");
  it.check(
    "INSTALL.md is in the package and is docs/install.md of the commit",
    existsSync(guide) &&
      readFileSync(guide, "utf8") === readFileSync(join(repo, "docs", "install.md"), "utf8"),
    "same bytes",
    existsSync(guide) ? "present" : "missing",
  );

  // ---- Start with the default data folder: %APPDATA%\LEMON -----------------------------------
  const roaming = join(box.home, "AppData", "Roaming", "LEMON");
  const profile = { ...box, data: roaming, host: join(roaming, "host") };
  const t0 = Date.now();
  let run = await launch(profile, { dataDir: false });
  const startMs = Date.now() - t0;
  const url = run.page.url();
  it.check(
    "the window shows the packaged page from file:, not a development server",
    url.startsWith("file:///") && url.includes("/resources/app/dist/ui/index.html"),
    "file:///.../resources/app/dist/ui/index.html",
    url.replace(/^file:\/\/\/.*?\/app\//, "file:///<box>/app/"),
  );
  const procs = boxProcesses(box);
  const hosts = hostServes(box, procs);
  it.check(
    "the host runs from the package's resources\\bin",
    hosts.length === 1 && hosts[0].exe.toLowerCase().includes("\\resources\\bin\\lemon-host.exe"),
    "one lemon-host.exe serve from resources\\bin",
    hosts.map((h) => h.exe.split("\\app\\")[1]),
  );
  const main = appProcesses(box, procs).find((p) => p.line.includes("--remote-debugging-port"));
  const nets = sockets(procs.map((p) => p.pid));
  // The only listeners allowed are Playwright's own debugging ports on the main process.
  const listeners = nets.tcp.filter((c) => c.state === "Listen" && c.pid !== main?.pid);
  it.check(
    "no LEMON process listens on a port (no development server)",
    listeners.length === 0,
    [],
    listeners,
  );
  it.check(
    "the data goes to %APPDATA%\\LEMON with its host folder",
    existsSync(join(roaming, "host", "store")),
    "<profile>\\AppData\\Roaming\\LEMON\\host\\store",
    existsSync(join(roaming, "host")) ? "host present" : "missing",
  );

  // ---- Open a project and change it by hand --------------------------------------------------
  const page = run.page;
  await newProject(page, {
    template: "Blank",
    name: "Tide pool survey",
    goal: "Count each creature once per pool visit.",
  });
  const first = (await result(page, "project.list")).projects.find(
    (p) => p.name === "Tide pool survey",
  )?.revision;
  await addNode(page, { kind: "Feature", title: "Visit log", detail: "One row per visit." });
  await card(page, "Visit log", "feature").waitFor({ timeout: 10000 });
  await selectCard(page, "Visit log", "feature");
  await renameInInspector(page, "Pool visit log");
  await card(page, "Pool visit log", "feature").waitFor({ timeout: 10000 });
  const listed = (await result(page, "project.list")).projects;
  const project = listed.find((p) => p.name === "Tide pool survey");
  const stored = await waitFor("the rename to be stored", async () => {
    const s = await result(page, "project.open", { project: project.id });
    return s.blueprint.nodes.some((n) => n.title === "Pool visit log") ? s : null;
  });
  it.check(
    "a node added and renamed in the window is in the stored project",
    stored.blueprint.nodes.length === 1 && stored.blueprint.revision === first + 2,
    { nodes: 1, revision: first + 2, title: "Pool visit log" },
    {
      nodes: stored.blueprint.nodes.length,
      revision: stored.blueprint.revision,
      title: stored.blueprint.nodes[0]?.title,
    },
  );
  const nodeId = stored.blueprint.nodes[0]?.id;

  // Quit as a person does: File, Close Window.
  const exited = new Promise((done) => run.child.once("exit", done));
  await menu(page, "File", "Close Window");
  await Promise.race([exited, delay(20000)]);
  const left = await waitFor(
    "the app's processes to end",
    () => boxProcesses(box).length === 0,
    20000,
  ).catch(() => false);
  it.check(
    "File, Close Window ends the app and its idle host",
    left === true,
    "no process of the box",
    boxProcesses(box).map(
      (p) => p.exe.split("\\").pop() + " " + (p.line.match(/ (serve|client|stand-in)/)?.[1] ?? ""),
    ),
  );

  run = await launch(profile, { dataDir: false });
  await openProject(run.page, "Tide pool survey");
  await card(run.page, "Pool visit log", "feature").waitFor({ timeout: 10000 });
  const again = await result(run.page, "project.open", { project: project.id });
  it.check(
    "after a new start the project and the hand change are there, same ID and revision",
    again.blueprint.revision === stored.blueprint.revision &&
      again.blueprint.nodes[0]?.id === nodeId,
    { revision: stored.blueprint.revision, node: nodeId },
    { revision: again.blueprint.revision, node: again.blueprint.nodes[0]?.id },
  );
  await quit(run);

  // Nothing of LEMON outside its data folder inside the profile, the temporary folder aside.
  // The app starts its host through lemon-host start and runs no Windows PowerShell, whose
  // StartupProfileData-NonInteractive cache INSTALL.md (Remove) named while the app started the
  // host through it. This audit's own PowerShell runs with the auditor's profile, not the box's.
  // No file outside %APPDATA%\LEMON is allowed.
  const unnamed = filesUnder(box.home)
    .map((f) => relative(box.home, f))
    .filter((f) => !f.startsWith(join("AppData", "Roaming", "LEMON") + sep));
  it.check(
    "every file the app wrote in the profile is inside %APPDATA%\\LEMON",
    unnamed.length === 0,
    { outside: [] },
    { outside: unnamed.slice(0, 10) },
  );
  if (unnamed.length)
    it.finding(
      "P2",
      "Starting LEMON writes a file outside its data folder that INSTALL.md does not name",
      {
        repro:
          "Start LEMON.exe with a fresh profile (USERPROFILE, APPDATA, LOCALAPPDATA in an empty folder), add and rename a node, quit, start again, quit, list the profile outside AppData\\Roaming\\LEMON.",
        evidence: unnamed.slice(0, 5),
        effect:
          "INSTALL.md (Remove) says LEMON itself writes nothing else. The Remove steps leave these files behind.",
      },
    );
  it.note("First start to Connected took " + startMs + " ms.");

  // ---- LEMON_DATA_DIR outside the profile is refused (INSTALL.md) ------------------------------
  const outside = join(box.dir, "outside data");
  const out = { ...box, data: outside, host: join(outside, "host") };
  run = await launch(out, { ready: false });
  const shown = await run.page
    .waitForFunction(
      () =>
        document.body?.innerText?.includes("LEMON could not start") ||
        document.querySelector("footer.statusbar")?.textContent?.includes("Connected"),
      undefined,
      { timeout: 30000 },
    )
    .then(() => run.page.evaluate(() => document.body.innerText.slice(0, 400)))
    .catch(() => "nothing within 30 s");
  it.check(
    "a data folder outside the profile is refused with LEMON could not start",
    shown.includes("LEMON could not start") && !existsSync(join(outside, "host", "store")),
    "LEMON could not start, nothing stored",
    shown.replace(/\s+/g, " ").slice(0, 200),
  );
  await quit(run);
  rmSync(outside, { recursive: true, force: true });

  // ---- Recover: start over by renaming the data folder ----------------------------------------
  const before = snapshot(roaming);
  renameSync(roaming, roaming + ".old");
  run = await launch(profile, { dataDir: false });
  const empty = (await result(run.page, "project.list")).projects;
  await quit(run);
  const oldAfter = snapshot(roaming + ".old");
  const hostFiles = (s) =>
    Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith("host/")));
  it.check(
    "start over: a renamed data folder gives an empty start and stays untouched",
    empty.length === 0 && JSON.stringify(hostFiles(oldAfter)) === JSON.stringify(hostFiles(before)),
    "no project, the old host files byte for byte",
    {
      projects: empty.length,
      same: JSON.stringify(hostFiles(oldAfter)) === JSON.stringify(hostFiles(before)),
    },
  );

  // ---- Recover: move to another computer by copying host/store only ---------------------------
  rmSync(roaming, { recursive: true, force: true });
  cpSync(join(roaming + ".old", "host", "store"), join(roaming, "host", "store"), {
    recursive: true,
  });
  run = await launch(profile, { dataDir: false });
  const moved = (await result(run.page, "project.list")).projects;
  const movedOpen = moved[0]
    ? await result(run.page, "project.open", { project: moved[0].id })
    : null;
  await quit(run);
  const keyOf = (root) => {
    const files = filesUnder(join(root, "host", "identity"));
    return files.length ? sha256File(files[0]) : null;
  };
  it.check(
    "moving host/store alone keeps the project and makes a new identity key",
    moved.length === 1 &&
      movedOpen?.blueprint.revision === stored.blueprint.revision &&
      keyOf(roaming) !== null &&
      keyOf(roaming) !== keyOf(roaming + ".old"),
    { projects: 1, revision: stored.blueprint.revision, newKey: true },
    {
      projects: moved.length,
      revision: movedOpen?.blueprint.revision,
      newKey: keyOf(roaming) !== keyOf(roaming + ".old"),
    },
  );

  // ---- Recover: an incomplete app folder shows "LEMON could not start" ------------------------
  const spare = { ...box, app: join(box.dir, "app2") };
  unpack(archive, spare);
  const bin = join(spare.stage, "resources", "bin", "lemon-host.exe");
  renameSync(bin, bin + ".gone");
  const spareProfile = { ...spare, data: join(box.home, "LEMON data spare") };
  spareProfile.host = join(spareProfile.data, "host");
  run = await launch(spareProfile, { ready: false });
  const failed = await run.page
    .waitForFunction(() => document.body?.innerText?.includes("LEMON could not start"), undefined, {
      timeout: 30000,
    })
    .then(() => run.page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 300)))
    .catch(() => "no such page");
  const detects = manifestProblems(spare.stage, spare.manifest);
  it.check(
    "a missing host program gives LEMON could not start, and lemon-build.json shows what is missing",
    failed.includes("LEMON could not start") && detects.some((d) => d.includes("lemon-host")),
    "could not start + lemon-host.exe missing",
    { page: failed, manifest: detects },
  );
  await quit(run);
  renameSync(bin + ".gone", bin);

  // ---- Recover: the default data folder cannot be made (INSTALL.md, Recover) -----------------
  // A file stands where %APPDATA%\LEMON would be, in a profile of its own. INSTALL.md: "The data
  // folder cannot be created or written" names the folder; close that message and LEMON ends.
  const blockedHome = join(box.dir, "home blocked");
  const blocked = {
    ...box,
    home: blockedHome,
    data: join(blockedHome, "AppData", "Roaming", "LEMON"),
  };
  blocked.host = join(blocked.data, "host");
  for (const sub of ["AppData/Roaming", "AppData/Local"])
    mkdirSync(join(blockedHome, sub), { recursive: true });
  writeFileSync(blocked.data, "A file where the data folder would be.\n");
  run = await launch(blocked, { dataDir: false, ready: false });
  const said = await run.page
    .waitForFunction(() => document.body?.innerText?.includes("LEMON could not start"), undefined, {
      timeout: 30000,
    })
    .then(() => run.page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").trim()))
    .catch(() => "no such page");
  const hostsWhileShown = hostServes(box).length;
  const ended = new Promise((done) => {
    if (run.child.exitCode !== null) done(run.child.exitCode);
    else run.child.once("exit", (code) => done(code));
  });
  // Escape as the keyboard gives it: the window listens in before-input-event, which a key sent
  // through the page (CDP) does not pass.
  const reached = pressKey(boxProcesses(box).map((p) => p.pid));
  const exitCode = await Promise.race([ended, delay(15000).then(() => "still running")]);
  const leftAfterEscape = boxProcesses(box).length;
  await quit(run);
  const madeThere = filesUnder(blockedHome).map((f) => relative(blockedHome, f));
  const folderNamed = said.includes("AppData\\Roaming\\LEMON");
  // The report keeps the message without the private part of the path.
  const saidShown = said.replace(/[A-Z]:\\[^:]*?AppData/, "<profile>\\AppData").slice(0, 200);
  const blockedOk = it.check(
    "a default data folder that cannot be made: LEMON could not start names it, starts no host, writes nothing, and Escape ends the app",
    said.includes("The data folder cannot be created or written") &&
      folderNamed &&
      hostsWhileShown === 0 &&
      exitCode !== "still running" &&
      leftAfterEscape === 0 &&
      madeThere.length === 1 &&
      madeThere[0] === join("AppData", "Roaming", "LEMON"),
    {
      message: "The data folder cannot be created or written: <profile>\\AppData\\Roaming\\LEMON",
      host: 0,
      escape: "the app ends",
      files: ["AppData\\Roaming\\LEMON (the planted file only)"],
    },
    {
      message: saidShown,
      folderNamed,
      host: hostsWhileShown,
      escapeReached: reached.length,
      exit: exitCode,
      processesAfterEscape: leftAfterEscape,
      files: madeThere.slice(0, 6),
    },
  );
  if (!blockedOk)
    it.finding(
      "P2",
      "A default data folder that cannot be made does not end in the message INSTALL.md describes",
      {
        repro:
          "Fresh profile; create a file named LEMON in %APPDATA%; start LEMON.exe without LEMON_DATA_DIR; read the window; press Escape.",
        evidence: { message: saidShown, exit: exitCode, files: madeThere.slice(0, 6) },
        effect:
          "INSTALL.md (Recover) says the message names the folder LEMON could not use and that closing it ends LEMON.",
      },
    );
  rmSync(blockedHome, { recursive: true, force: true });

  // ---- Remove: close, delete the app folder, delete the data folder ---------------------------
  rmSync(spare.app, { recursive: true, force: true });
  rmSync(spareProfile.data, { recursive: true, force: true });
  const traces1 = systemTraces();
  const added = traceDiff(traces0, traces1);
  it.check(
    "LEMON left no registry key, menu entry, service or system folder",
    Object.keys(added).length === 0,
    {},
    added,
  );
  it.check(
    "after removal nothing of the deleted copy is left",
    !existsSync(spare.app) && !existsSync(spareProfile.data),
    "both folders gone",
    { app: existsSync(spare.app), data: existsSync(spareProfile.data) },
  );
  rmSync(roaming + ".old", { recursive: true, force: true });
  return it.settle();
}
