// Item 10: boundaries. Processes and sockets while listing, opening, exporting and previewing;
// the page's reach; hostile names, IDs and paths; the bridge's bad lines; secrets in replies and
// files; the access lists of the key files.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import {
  Item,
  appEnv,
  boxProcesses,
  call,
  delay,
  filesUnder,
  hostServes,
  killTree,
  launch,
  needles,
  occurrences,
  powershell,
  quit,
  result,
  saveDialog,
  snapshot,
  sockets,
  waitFor,
  windowsOf,
} from "./lib.mjs";
import { profileOf } from "./item4.mjs";
import { projectFiles } from "./item5.mjs";
import { bottomTab, menu, newProject, openProject } from "./ui.mjs";

/**
 * Watch for processes that start inside the box or as children of its processes. A single
 * PowerShell samples the process table every 100 ms, so a child that lives that long is seen.
 */
function watchProcesses(box) {
  const script =
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "$top = $env:AUDIT_TOP.ToLower(); $seen = @{}; $first = $true; " +
    "while ($true) { $all = @(Get-CimInstance Win32_Process); $mine = @{}; " +
    "foreach ($p in $all) { if (($p.ExecutablePath -and $p.ExecutablePath.ToLower().Contains($top)) -or ($p.CommandLine -and $p.CommandLine.ToLower().Contains($top))) { $mine[[int]$p.ProcessId] = 1 } }; " +
    "foreach ($p in $all) { $id = [int]$p.ProcessId; if (-not $seen.ContainsKey($id) -and ($mine.ContainsKey($id) -or $mine.ContainsKey([int]$p.ParentProcessId))) { $seen[$id] = 1; " +
    "[Console]::Out.WriteLine((ConvertTo-Json -Compress @{ pid = $id; ppid = [int]$p.ParentProcessId; name = $p.Name; line = [string]$p.CommandLine; base = $first })) } }; " +
    "if ($first) { [Console]::Out.WriteLine('{\"ready\":true}') }; $first = $false; [Console]::Out.Flush(); Start-Sleep -Milliseconds 100 }";
  const env = { ...process.env, AUDIT_TOP: box.top };
  for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
  const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  let text = "";
  child.stdout.on("data", (d) => (text += d.toString("utf8")));
  const lines = () =>
    text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  return {
    ready: () => waitFor("the process watch", () => lines().some((l) => l.ready), 30000),
    stop() {
      child.kill();
      return lines().filter((l) => !l.ready && !l.base);
    },
  };
}

/** docs/protocol.md: an ID is 1 to 80 characters of A-Z a-z 0-9 _ -. */
const ID_ALPHABET = /^[A-Za-z0-9_-]{1,80}$/;

/** The node IDs in the stored file of a project, read from the disk. */
function projectNodes(profile, project) {
  const file = projectFiles(profile)[project];
  if (!file) return [];
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    const nodes = stored.nodes ?? stored.blueprint?.nodes ?? [];
    return nodes.map((n) => n.id);
  } catch {
    return [];
  }
}

/**
 * Drive the packaged bridge as the app does (lemon-host client --root <data>\host, the box's
 * profile, providers off): an empty line, hello, a line of 16 MiB + 4 KiB, hello, then the end of
 * its input. Resolves every reply line, parsed, and whether the bridge ended with its input.
 */
async function bridgeLines(box, profile) {
  const exe = join(box.stage, "resources", "bin", "lemon-host.exe");
  const child = spawn(exe, ["client", "--root", profile.host], {
    env: appEnv(profile),
    cwd: box.tmp,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = [];
  let rest = "";
  child.stdout.on("data", (d) => {
    rest += d.toString("utf8");
    for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
      lines.push(rest.slice(0, at).replace(/\r$/, ""));
      rest = rest.slice(at + 1);
    }
  });
  child.stdin.on("error", () => {});
  const ended = new Promise((done) => child.once("exit", (code) => done(code)));
  const write = (data) =>
    new Promise((done) => {
      if (child.stdin.write(data)) done();
      else child.stdin.once("drain", done);
    });
  const replies = (n, ms) =>
    waitFor(n + " bridge replies", () => lines.length >= n, ms).catch(() => {});
  const hello = (id) =>
    JSON.stringify({ jsonrpc: "2.0", protocol: 1, id, method: "hello", params: {} }) + "\n";
  const large = 16 * 1024 * 1024 + 4096;
  try {
    await write("\n");
    await replies(1, 15000);
    await write(hello("audit-after-empty"));
    await replies(2, 15000);
    // The large line in parts of 1 MiB, as a stream would bring it.
    const part = Buffer.alloc(1024 * 1024, 0x78);
    for (let sent = 0; sent < large; sent += part.length)
      await write(part.subarray(0, Math.min(part.length, large - sent)));
    await write("\n");
    await replies(3, 60000);
    await write(hello("audit-after-large"));
    await replies(4, 15000);
    // A late fifth line would be a second reply to one of the four.
    await delay(1000);
  } finally {
    child.stdin.end();
  }
  const code = await Promise.race([ended, delay(15000).then(() => "still running")]);
  if (code === "still running") killTree(child.pid);
  const parsed = lines.map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  });
  return { replies: lines, parsed, largeBytes: large, ended: code };
}

/** Owner and access rules of each file: [{ file, owner, rules: [{ who, rights, type, inherited }] }]. */
function keyAccessLists(files) {
  const run = powershell(
    "$out = @(foreach ($f in @($env:AUDIT_KEYS -split '\\|')) { if ($f) { $a = Get-Acl -LiteralPath $f; " +
      "@{ file = [string](Split-Path -Leaf (Split-Path -Parent (Split-Path -Parent $f))) + '\\' + " +
      "(Split-Path -Leaf (Split-Path -Parent $f)) + '\\' + (Split-Path -Leaf $f); owner = [string]$a.Owner; " +
      "rules = @($a.Access | ForEach-Object { @{ who = [string]$_.IdentityReference; rights = [string]$_.FileSystemRights; " +
      "type = [string]$_.AccessControlType; inherited = [bool]$_.IsInherited } }) } } }); " +
      "ConvertTo-Json -Compress -Depth 5 -InputObject $out",
    { AUDIT_KEYS: files.join("|") },
  );
  try {
    return JSON.parse(run.out || "[]");
  } catch {
    return [];
  }
}

/** LEMON's own files in the window's part of the data folder (docs/install.md, docs/remote.md). */
const WINDOW_FILES = /^(window|remote)\.json(\.tmp|\.damaged)?$/i;

/**
 * A reader of paths of the home in a file's bytes, as UTF-8 and as UTF-16LE, with %XX decoded,
 * case and separators ignored. The data folder's own path (the box, one folder, then the data
 * folder's path below it) is counted apart when allowDataFolder is set, and the own path of the
 * folder the app was extracted into when allowAppFolder is set. Everything else that
 * names the home, the box, the profile or the user name is returned, with those parts replaced
 * by <home>, <box> and <user>, so the report holds no private path.
 */
export function homePathsIn(profile, box, user) {
  const norm = (text) => text.toLowerCase().replaceAll("\\\\", "/").replaceAll("\\", "/");
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const decoded = (text) =>
    text.replace(/(%[0-9a-f]{2})+/gi, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  const home = norm(homedir());
  const top = norm(box.top);
  const below = norm(relative(box.dir, profile.data));
  const dataFolder = new RegExp(
    escape(top) + "/[^/\\x00-\\x1f]{1,40}/" + escape(below) + "(?![0-9a-z_.-])",
    "g",
  );
  // The folder the archive was extracted into, and nothing beside it: a neighbour whose name
  // only starts the same is not the app folder.
  const appFolder = new RegExp(escape(norm(box.stage)) + '(?![^/\\x00-\\x1f"<>|])', "g");
  const userMark = user.length >= 3 ? "/" + norm(user) + "/" : null;
  const marks = [home, top, norm(box.home), ...(userMark ? [userMark] : [])];
  return (bytes, { allowDataFolder, allowAppFolder = false }) => {
    let data = 0;
    let app = 0;
    const other = new Set();
    for (const raw of [bytes.toString("utf8"), bytes.toString("utf16le")]) {
      let text = norm(decoded(raw));
      if (allowDataFolder) text = text.replace(dataFolder, () => (data++, "<data>"));
      if (allowAppFolder) text = text.replace(appFolder, () => (app++, "<app>"));
      // Every place a mark starts; a place inside a path already taken adds nothing new.
      const places = [];
      for (const mark of marks)
        for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) places.push(at);
      let end = -1;
      for (const at of places.sort((a, b) => a - b)) {
        if (at < end) continue;
        const path = text.slice(at, at + 160).split(/[\x00-\x1f"<>|]/)[0];
        end = at + path.length;
        other.add(
          path
            .replaceAll(top, "<box>")
            .replaceAll(home, "<home>")
            .replaceAll(userMark ?? "\u0000", "/<user>/"),
        );
      }
    }
    return { dataFolder: data, appFolder: app, other: [...other].slice(0, 6) };
  };
}

/** Remote endpoints that are not this computer. */
const external = (tcp) =>
  tcp.filter(
    (c) =>
      c.state !== "Listen" &&
      c.state !== "Bound" &&
      !/^(127\.|::1|0\.0\.0\.0|::)/.test(c.remote) &&
      !c.remote.startsWith("0.0.0.0"),
  );

export async function item10(ctx) {
  const it = new Item(10, "Boundaries");
  const { box } = ctx;
  const profile = profileOf(box, "10");
  const replies = [];
  const keep = (label, reply) => {
    replies.push({ label, text: JSON.stringify(reply) });
    return reply;
  };

  // ---- a fresh start: what the app connects to on its own -------------------------------------
  const seen = new Map();
  let watching = true;
  const sampler = (async () => {
    while (watching) {
      const procs = boxProcesses(box);
      for (const c of external(sockets(procs.map((p) => p.pid)).tcp)) {
        const p = procs.find((x) => x.pid === c.pid);
        const role = /--type=utility[^"]*network/i.test(p?.line ?? "")
          ? "LEMON.exe network service"
          : /lemon-host/i.test(p?.exe ?? "")
            ? "lemon-host.exe"
            : "LEMON.exe";
        seen.set(c.remote, role);
      }
      await delay(200);
    }
  })();
  let run = await launch(profile);
  await delay(12000);
  watching = false;
  await sampler;
  const dns = powershell(
    "Get-DnsClientCache -ErrorAction SilentlyContinue | Where-Object { $_.Entry -match 'gvt1' } | ForEach-Object { $_.Entry + ' ' + $_.Data }",
  ).out.trim();
  const dict = join(profile.data, "Dictionaries");
  const dictionaries = existsSync(dict)
    ? readdirSync(dict).map((f) => f + " " + statSync(join(dict, f)).size + " bytes")
    : [];
  it.check(
    "a fresh start opens no connection to another computer",
    seen.size === 0,
    "no external TCP connection from any LEMON process",
    { connections: Object.fromEntries(seen), dictionaries },
  );
  if (seen.size)
    it.finding("P2", "Every fresh start downloads a spellcheck dictionary from the internet", {
      repro:
        "Unpack the zip, start LEMON.exe with an empty data folder on a Windows whose display language is not English (here Korean), and list the TCP connections of the LEMON processes for the first 12 seconds (Get-NetTCPConnection).",
      evidence: {
        connections: Object.fromEntries(seen),
        dataFolder: dictionaries,
        dnsCache: dns.split(/\r?\n/).slice(0, 4),
      },
      effect:
        "Chromium's spellchecker in the network service process connects to Google (redirector.gvt1.com and a gvt1.com mirror) and stores an 11 MB dictionary in the data folder, although spellcheck is off in the window and docs/ui.md says nothing is loaded from the network. It reveals the address and the language of the computer to a third party; no project data is sent. Way around: none for the user; the app could disable the spellchecker for its session.",
    });

  const page = run.page;
  try {
    await newProject(page, { template: "Frame lab sample", name: "Boundary lab" });
    const project = (await result(page, "project.list")).projects.find(
      (p) => p.name === "Boundary lab",
    ).id;
    await delay(1500);

    // ---- listing, opening, exporting and previewing --------------------------------------------
    const procs0 = boxProcesses(box);
    const host = hostServes(box, procs0)[0];
    const watch = watchProcesses(box);
    await watch.ready();
    const nets0 = sockets(procs0.map((p) => p.pid));
    const hostNets = [];
    const sampleHost = () =>
      hostNets.push(
        ...(() => {
          const s = sockets(
            boxProcesses(box)
              .filter((p) => /lemon-host/i.test(p.exe))
              .map((p) => p.pid),
          );
          return [...s.tcp, ...s.udp];
        })(),
      );
    keep("list", await call(page, "project.list"));
    await page.getByRole("button", { name: "Refresh projects" }).click();
    sampleHost();
    keep("open", await call(page, "project.open", { project }));
    await openProject(page, "Boundary lab");
    sampleHost();
    // Export as a person does: File, Export Blueprint, Save.
    await menu(page, "File", "Export Blueprint");
    const saved = join(box.dir, "exports", "boundary.blueprint.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(box.dir, "exports"), { recursive: true });
    const pids = boxProcesses(box).map((p) => p.pid);
    const dialog = await waitFor(
      "the Save dialog",
      () => windowsOf(pids).find((w) => w.cls === "#32770"),
      15000,
    ).catch(() => null);
    const pressed = dialog ? saveDialog(pids, saved) : { found: false };
    await waitFor(
      "the export file",
      () => existsSync(saved) && statSync(saved).size > 0,
      15000,
    ).catch(() => null);
    sampleHost();
    const exported = keep("export", await call(page, "project.export", { project }));
    // Preview: Impact and Memory.
    const impact = await bottomTab(page, "Impact");
    await impact.getByRole("button", { name: "Suggest a correction" }).click();
    await impact.getByRole("button", { name: "Preview", exact: true }).click();
    await impact.getByText("Preview. Nothing has changed.").waitFor({ timeout: 10000 });
    const memory = await bottomTab(page, "Memory");
    await memory
      .getByRole("region")
      .or(memory.locator("pre"))
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => {});
    await delay(800);
    sampleHost();
    const started = watch.stop();
    const nets1 = sockets(boxProcesses(box).map((p) => p.pid));
    const key = (c) => c.pid + " " + c.local + " " + c.remote;
    const before = new Set(nets0.tcp.map(key));
    const newExternal = external(nets1.tcp).filter((c) => !before.has(key(c)));
    it.check(
      "listing, opening, exporting and previewing start no process",
      started.length === 0,
      [],
      started.map((p) => p.name + " " + p.line.slice(0, 120)),
    );
    it.check(
      "the host opens no socket and the app no new external connection meanwhile",
      hostNets.length === 0 && newExternal.length === 0 && !!host,
      { host: [], appExternal: [] },
      { host: hostNets, appExternal: newExternal },
    );
    const fileText = existsSync(saved) ? readFileSync(saved, "utf8") : "";
    it.check(
      "File, Export Blueprint saves the host's deterministic JSON through the Save dialog",
      !!pressed.saved && exported.ok && fileText === exported.result.json,
      "saved bytes equal project.export",
      {
        dialog: dialog?.title ?? "none",
        suggested: pressed.suggested,
        saved: !!pressed.saved,
        same: exported.ok && fileText === exported.result.json,
      },
    );
    // The native dialog's own title bar, read from the window (GetWindowText), as a person sees it.
    const dialogTitle = dialog ? dialog.title.replace(/[0-9a-f-]{36}/, "<uuid>") : null;
    const titled = it.check(
      'the Save dialog of File, Export Blueprint is titled "Export Blueprint"',
      dialog?.title === "Export Blueprint" && pressed.title === "Export Blueprint",
      "Export Blueprint",
      { dialog: dialogTitle, filled: pressed.title ?? null, suggested: pressed.suggested ?? null },
    );
    if (!titled)
      it.finding("P2", 'The Save dialog of Export Blueprint is not titled "Export Blueprint"', {
        repro: "Open a project, File, Export Blueprint, and read the title of the Save dialog.",
        evidence: { title: dialogTitle, suggested: pressed.suggested ?? null },
        effect:
          "The dialog's title bar does not say what is being saved (G5-AUDIT-3 saw 'blob:file:///' and a UUID). Way around: none needed; the suggested name and the saved bytes are checked above.",
      });

    // ---- the page has no Node, no shell and cannot go anywhere ----------------------------------
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      res.end("x");
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const port = server.address().port;
    const target = "http://127.0.0.1:" + port;
    const page0 = page.url();
    const shape = await page.evaluate(() => ({
      keys: Object.keys(window.lemon).sort(),
      require: typeof window.require,
      process: typeof window.process,
      module: typeof window.module,
      frozen: (() => {
        try {
          window.lemon.call = null;
          return window.lemon.call !== null;
        } catch {
          return true;
        }
      })(),
    }));
    const attempts = await page.evaluate(async (url) => {
      const out = {};
      out.windowOpen = String(window.open(url + "/open"));
      try {
        await fetch(url + "/fetch");
        out.fetch = "answered";
      } catch (e) {
        out.fetch = "refused: " + e.name;
      }
      await new Promise((done) => {
        const img = new Image();
        img.onload = () => done((out.image = "loaded"));
        img.onerror = () => done((out.image = "refused"));
        img.src = url + "/img";
        setTimeout(() => done((out.image ??= "nothing")), 1500);
      });
      try {
        const ws = new WebSocket(url.replace("http", "ws") + "/ws");
        await new Promise((done) => {
          ws.onopen = () => done((out.ws = "open"));
          ws.onerror = () => done((out.ws = "refused"));
          setTimeout(() => done((out.ws ??= "nothing")), 1500);
        });
      } catch (e) {
        out.ws = "refused: " + e.name;
      }
      const frame = document.createElement("iframe");
      frame.src = url + "/frame";
      document.body.appendChild(frame);
      await new Promise((r) => setTimeout(r, 800));
      frame.remove();
      return out;
    }, target);
    await page
      .evaluate((url) => {
        window.location.href = url + "/navigate";
      }, target)
      .catch(() => {});
    await delay(1000);
    await page
      .evaluate(() => {
        window.location.href = "file:///C:/Windows/win.ini";
      })
      .catch(() => {});
    await delay(1000);
    const windowsNow = run.app.windows().length;
    const page1 = page.url();
    const shutdown = keep("shutdown", await call(page, "shutdown"));
    const unknown = keep("unknown", await call(page, "hosts.unknown"));
    const arrayParams = keep(
      "array params",
      await page.evaluate(() => window.lemon.call("project.list", [])),
    );
    server.close();
    it.check(
      "window.lemon has three members; require and process do not exist",
      JSON.stringify(shape.keys) === JSON.stringify(["call", "info", "windowAction"]) &&
        shape.require === "undefined" &&
        shape.process === "undefined",
      { keys: ["call", "info", "windowAction"], require: "undefined", process: "undefined" },
      shape,
    );
    it.check(
      "navigation, new windows, fetch, images, sockets and frames reach nothing",
      hits === 0 && page1 === page0 && windowsNow === 1 && attempts.windowOpen === "null",
      { hits: 0, url: "unchanged", windows: 1 },
      { hits, url: page1 === page0 ? "unchanged" : page1, windows: windowsNow, ...attempts },
    );
    it.check(
      "shutdown, an unknown method and non-object params are refused",
      !shutdown.ok && !unknown.ok && !arrayParams.ok,
      "three refusals",
      { shutdown: shutdown.error, unknown: unknown.error, array: arrayParams.error },
    );

    // ---- hostile names, IDs and paths ------------------------------------------------------------
    const hostile = [
      "..\\..\\evil-dotdot",
      "../../evil-slash",
      "C:\\Windows\\Temp\\evil-absolute",
      "\\\\?\\C:\\evil-verbatim",
      "\\\\.\\pipe\\evil-pipe",
      "CON",
      "NUL",
      "COM1",
      "aux.json",
      "evil-long-" + "x".repeat(4096),
      "evil\u0000nul",
      "evil\ttab\nline",
      "evil\u202Eright-to-left",
      "%USERPROFILE%\\evil-env",
      "evil:stream",
    ];
    const outside0 = snapshot(box.dir);
    const outcomes = [];
    let created = 0;
    for (const h of hostile) {
      const open = keep("open " + h.slice(0, 30), await call(page, "project.open", { project: h }));
      const make = keep(
        "create " + h.slice(0, 30),
        await call(page, "project.create", { template: "blank", name: h, goal: h }),
      );
      if (make.ok) created += 1;
      const state = await result(page, "project.open", { project });
      const node = keep(
        "addNode " + h.slice(0, 30),
        await call(page, "project.edit", {
          project,
          base: state.blueprint.revision,
          change: "audit-hostile-" + outcomes.length,
          instruction: false,
          edit: {
            op: "addNode",
            node: { id: h, kind: "feature", title: "t", detail: "", x: 0, y: 0, folded: false },
          },
        }),
      );
      // A fresh base: an accepted node above moved the revision on.
      const fresh = await result(page, "project.open", { project });
      const change = keep(
        "change id",
        await call(page, "project.edit", {
          project,
          base: fresh.blueprint.revision,
          change: h,
          instruction: false,
          edit: { op: "project", name: "Boundary lab", goal: "g" },
        }),
      );
      const artifact = keep(
        "artifact",
        await call(page, "run.artifact", { project, run: h, attempt: h, path: h }),
      );
      const focus = keep("focus", await call(page, "project.open", { project, focus: h }));
      outcomes.push({
        input: JSON.stringify(h.length > 40 ? h.slice(0, 40) + "…" : h),
        open: open.ok ? "opened" : open.error.kind,
        create: make.ok ? "created as " + make.result.blueprint.id.slice(0, 16) : make.error.kind,
        nodeId: node.ok ? "accepted" : node.error.kind,
        changeId: change.ok ? "accepted" : change.error.kind,
        artifact: artifact.ok ? "answered" : artifact.error.kind,
        focus: focus.ok ? "fell back" : focus.error.kind,
      });
    }
    const outside1 = snapshot(box.dir);
    const appeared = Object.keys(outside1).filter(
      (k) =>
        !outside0[k] &&
        !k.startsWith("home/LEMON data 10/") &&
        !k.startsWith("exports/") &&
        !k.startsWith("tmp/"),
    );
    const evilPaths = Object.keys(outside1).filter((k) => /evil/i.test(k));
    const elsewhere = [
      "C:\\Windows\\Temp\\evil-absolute",
      "C:\\evil-verbatim",
      join(homedir(), "evil-env"),
    ].filter((p) => existsSync(p));
    const projectsDir = readdirSync(join(profile.host, "store", "projects"));
    it.check(
      "hostile names, IDs and paths are refused or kept as data; nothing is written outside the data folder",
      outcomes.every((o) => o.open !== "opened" && o.artifact !== "answered") &&
        appeared.length === 0 &&
        evilPaths.length === 0 &&
        elsewhere.length === 0 &&
        projectsDir.every((f) => /^[A-Za-z0-9_.-]+$/.test(f)),
      "no hostile project opened, no new path outside the data folder, project files named by ID",
      {
        outcomes,
        created,
        appeared: appeared.slice(0, 5),
        evilPaths: evilPaths.slice(0, 5),
        elsewhere,
        projectFiles: projectsDir.length,
      },
    );
    // IDs on their own. docs/protocol.md: an ID is 1 to 80 characters of A-Z a-z 0-9 _ - (`id`,
    // and `change` "same alphabet as id"). Windows device names (CON, NUL, COM1) fit it, so the
    // documents allow them; every other hostile input above does not. An ID outside the alphabet
    // is refused. One inside it may be accepted, but only as data: the node is in the stored
    // project, the change in the history, and no file or folder anywhere is named after it.
    const tried = hostile.map((h, i) => ({ raw: h, ...outcomes[i] }));
    const accepted = (o) => o.nodeId === "accepted" || o.changeId === "accepted";
    const outsideAccepted = tried.filter((o) => !ID_ALPHABET.test(o.raw) && accepted(o));
    const insideAccepted = tried.filter((o) => ID_ALPHABET.test(o.raw) && accepted(o));
    const storedNow = projectNodes(profile, project);
    const historyIds = new Set(
      (await result(page, "project.history", { project, limit: 500 })).changes.map((c) => c.id),
    );
    const notKept = insideAccepted
      .filter(
        (o) =>
          (o.nodeId === "accepted" && !storedNow.includes(o.raw)) ||
          (o.changeId === "accepted" && !historyIds.has(o.raw)),
      )
      .map((o) => o.input);
    const names = new Set(insideAccepted.map((o) => o.raw.toLowerCase()));
    const namedAfter = Object.keys(outside1).filter((k) =>
      k
        .split("/")
        .filter(Boolean)
        .some((part) => names.has(part.split(".")[0].toLowerCase())),
    );
    const idsOk = outsideAccepted.length === 0 && notKept.length === 0 && namedAfter.length === 0;
    it.check(
      "node and change IDs outside the ID alphabet are refused; device names, which the alphabet allows (docs/protocol.md), are kept as data and no file or folder is named after an ID",
      idsOk,
      { outsideAlphabetAccepted: [], acceptedButNotStored: [], filesNamedAfterAnId: [] },
      {
        insideAlphabet: tried
          .filter((o) => ID_ALPHABET.test(o.raw))
          .map((o) => ({ input: o.input, nodeId: o.nodeId, changeId: o.changeId })),
        outsideAlphabetAccepted: outsideAccepted.map((o) => ({
          input: o.input,
          nodeId: o.nodeId,
          changeId: o.changeId,
        })),
        acceptedButNotStored: notKept,
        filesNamedAfterAnId: namedAfter.slice(0, 5),
      },
    );
    if (outsideAccepted.length || namedAfter.length)
      it.finding("P2", "An ID that the documents do not allow is accepted, or names a file", {
        repro:
          "Through window.lemon.call, project.edit with { op: 'addNode', node: { id: <input>, kind: 'feature', … } }, then on the next revision a project.edit whose change is <input>; list every path of the data folder and the app folder.",
        evidence: {
          outsideAlphabetAccepted: outsideAccepted.map((o) => o.input),
          namedAfter: namedAfter.slice(0, 5),
        },
        effect:
          "docs/protocol.md allows IDs of 1 to 80 characters of A-Z a-z 0-9 _ -. An ID used as a file name on Windows can address a device or another folder.",
      });
    if (notKept.length)
      it.finding("P1", "A node or change that the host accepted is not kept", {
        repro:
          "Through window.lemon.call, add a node whose ID is CON (also NUL, COM1), then send a change whose ID is CON; read the stored project file and project.history.",
        evidence: { acceptedButNotStored: notKept },
        effect:
          "The host acknowledged a write that the stored project or its history does not hold.",
      });
    const alive = await call(page, "hello");
    it.check(
      "the host still answers after the hostile requests",
      alive.ok,
      "hello answered",
      alive.ok,
    );

    // ---- the bridge: an empty line and a line above 16 MiB (docs/protocol.md, Envelope) -------
    // "A request that cannot be parsed gets code -32600 and kind invalid. Its id is null. So do an
    // empty line and a line above 16 MiB ...: each line gets one reply, and the connection reads
    // the next line." The packaged lemon-host client, on this data folder, as the app starts it.
    const bridge = await bridgeLines(box, profile);
    for (const [i, line] of bridge.replies.entries())
      replies.push({ label: "bridge " + i, text: line });
    const refusal = (r) =>
      r?.id === null && r?.error?.code === -32600 && r?.error?.data?.kind === "invalid";
    const answered = (r, id) => r?.id === id && r?.result?.protocol === 1;
    const [r0, r1, r2, r3] = bridge.parsed;
    const bridgeOk =
      bridge.parsed.length === 4 &&
      refusal(r0) &&
      answered(r1, "audit-after-empty") &&
      refusal(r2) &&
      answered(r3, "audit-after-large") &&
      bridge.ended !== "still running";
    it.check(
      "on the bridge (lemon-host client) an empty line and a line above 16 MiB each get one invalid reply with id null, and the next request is answered",
      bridgeOk,
      {
        replies: 4,
        order: ["-32600 invalid id null", "hello", "-32600 invalid id null", "hello"],
        endsWithItsInput: true,
      },
      {
        replies: bridge.parsed.length,
        order: bridge.parsed.map((r) =>
          r?.error
            ? `${r.error.code} ${r.error.data?.kind} id ${r.id}`
            : r?.result
              ? `${r.id} protocol ${r.result.protocol}`
              : "unreadable",
        ),
        largeLineBytes: bridge.largeBytes,
        ended: bridge.ended,
      },
    );
    if (!bridgeOk)
      it.finding(
        "P2",
        "The bridge does not answer an empty line or a line above 16 MiB as documented",
        {
          repro:
            "With LEMON running, start <app>\\resources\\bin\\lemon-host.exe client --root <data>\\host and write: an empty line, a hello request, 16 MiB + 4 KiB of 'x' and a line feed, a hello request.",
          evidence: { replies: bridge.parsed.length, ended: bridge.ended },
          effect:
            "docs/protocol.md: each such line gets one reply with code -32600, kind invalid and id null, and the connection reads the next line.",
        },
      );

    // ---- secrets: user name, home path, key bytes ------------------------------------------------
    const user = process.env.USERNAME ?? "";
    const list = [
      ...needles(homedir()),
      ...needles(box.home),
      ...needles(box.top),
      ...(user.length >= 3 ? ["\\" + user + "\\", "/" + user + "/"] : []),
    ];
    const keyFiles = [
      ...filesUnder(join(profile.host, "identity")),
      ...filesUnder(join(profile.host, "local")),
    ];
    // Key material as byte patterns: the raw bytes, a decoded text form, and their hex and base64.
    const keyPatterns = [];
    const keyShape = [];
    for (const f of keyFiles) {
      const bytes = readFileSync(f);
      const text = bytes.toString("utf8").trim();
      const raws = [bytes];
      if (/^[A-Za-z0-9+/=_-]{16,}$/.test(text)) {
        if (/^[0-9a-f]+$/i.test(text) && text.length % 2 === 0) raws.push(Buffer.from(text, "hex"));
        else raws.push(Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
      }
      keyShape.push(
        f.slice(profile.data.length + 1) +
          ": " +
          bytes.length +
          " bytes, " +
          (raws.length > 1 ? "text" : "binary"),
      );
      for (const raw of raws) {
        if (raw.length < 16) continue;
        const middle = raw.subarray(Math.floor(raw.length / 2) - 8, Math.floor(raw.length / 2) + 8);
        keyPatterns.push(
          middle,
          Buffer.from(middle.toString("hex")),
          Buffer.from(raw.toString("base64").slice(4, 28)),
          Buffer.from(raw.toString("base64url").slice(4, 28)),
        );
      }
    }
    const keyIn = (bytes) => keyPatterns.some((p) => p.length >= 12 && bytes.includes(p));
    const pathIn = (bytes) =>
      occurrences(bytes, list).map((n) =>
        n.toLowerCase().includes(box.top.toLowerCase().slice(-20))
          ? "box path"
          : n.includes(user)
            ? "user name or home"
            : "home",
      );
    const hits1 = [];
    for (const r of replies) {
      const bytes = Buffer.from(r.text);
      const found = pathIn(bytes);
      if (found.length || keyIn(bytes))
        hits1.push({ where: "reply " + r.label, found, key: keyIn(bytes) });
    }
    const notices = await page
      .locator(".notices")
      .innerText()
      .catch(() => "");
    if (pathIn(Buffer.from(notices)).length)
      hits1.push({ where: "notice", found: notices.slice(0, 120) });
    if (fileText && (pathIn(Buffer.from(fileText)).length || keyIn(Buffer.from(fileText))))
      hits1.push({ where: "export file" });
    it.note("Key files: " + keyShape.join("; "));
    const ownKey = (f) => keyFiles.some((k) => k.toLowerCase() === f.toLowerCase());
    const fileHits = [];
    for (const f of filesUnder(profile.data)) {
      if (ownKey(f)) continue;
      let bytes;
      try {
        bytes = readFileSync(f);
      } catch {
        continue;
      }
      const found = [...new Set(pathIn(bytes))];
      const key = keyIn(bytes);
      if (found.length || key)
        fileHits.push({ file: f.slice(profile.data.length + 1), path: found, key });
    }
    const hostHits = fileHits.filter((h) => h.file.startsWith("host"));
    it.check(
      "no reply, notice, export or host file holds the user name, the home path or key bytes",
      hits1.length === 0 && hostHits.length === 0,
      [],
      { replies: hits1, hostFiles: hostHits },
    );
    // The window's part of the data folder. docs/install.md: "Chromium's own files in the data
    // folder (for example the LOG files under Local Storage and Session Storage) hold the full
    // path of the data folder". That path, in Chromium's own files, is allowed. "Chromium's cache
    // of compiled code, the folder Code Cache, also holds the full path of the folder LEMON was
    // extracted into". That path, in the files under Code Cache only, is allowed. Any other path
    // of the home, the app folder's path in any other file, the user name anywhere else, any key
    // bytes, and any path at all in LEMON's own window files (window.json, remote.json: size,
    // position, remote hosts) are not.
    const homeIn = homePathsIn(profile, box, user);
    const windowHits = [];
    const dataPathOnly = [];
    const appPathOnly = [];
    for (const f of filesUnder(profile.data)) {
      const rel = f.slice(profile.data.length + 1);
      if (rel.startsWith("host" + sep) || ownKey(f)) continue;
      let bytes;
      try {
        bytes = readFileSync(f);
      } catch {
        continue;
      }
      const lemonOwn = WINDOW_FILES.test(rel);
      const seen = homeIn(bytes, {
        allowDataFolder: !lemonOwn,
        allowAppFolder: rel.startsWith("Code Cache" + sep),
      });
      const key = keyIn(bytes);
      if (seen.other.length || key)
        windowHits.push({
          file: rel,
          owner: lemonOwn ? "LEMON" : "Chromium",
          paths: seen.other,
          key,
        });
      else if (seen.appFolder) appPathOnly.push(rel);
      else if (seen.dataFolder) dataPathOnly.push(rel);
    }
    it.check(
      "no file of the window's part of the data folder holds the user name, the home path or key bytes, but for the data folder's own path in Chromium's files and the app folder's own path in Chromium's Code Cache (docs/install.md)",
      windowHits.length === 0,
      {
        otherPaths: [],
        allowed:
          "the data folder's path in Chromium's own files; the app folder's path in the files under Code Cache",
      },
      {
        otherPaths: windowHits.slice(0, 12),
        dataFolderPathOnly: dataPathOnly.slice(0, 12),
        appFolderPathOnly: appPathOnly.slice(0, 12),
      },
    );
    if (windowHits.length)
      it.finding(
        "P2",
        "A file in the window's part of the data folder holds a path of the home that INSTALL.md does not name",
        {
          repro:
            "Unpack the zip into a folder inside the profile, start LEMON.exe once, create a project, quit, and search the data folder outside host\\ for the profile path (UTF-8 and UTF-16), for example with Select-String -Encoding Unicode.",
          evidence: windowHits.slice(0, 8),
          effect:
            "docs/install.md names only the data folder's own path in Chromium's files and the app folder's own path in the files under Code Cache. Any other path of the home, or the app folder's path in another file, is not named there. It stays on this computer; a copied or shared data folder reveals it. Way around: share only host\\store.",
        },
      );
    const acl = powershell(
      "foreach ($f in @($env:AUDIT_KEYS -split '\\|')) { if ($f) { (Get-Acl -LiteralPath $f).Access | ForEach-Object { [string]$_.IdentityReference + ' ' + [string]$_.FileSystemRights + ' inherited=' + $_.IsInherited } } }",
      { AUDIT_KEYS: keyFiles.join("|") },
    ).out.trim();
    // Private on Windows: an ACL of the file's own that lets in only the user, SYSTEM and
    // Administrators. Anything inherited from the folder is whatever the folder allows.
    const rules = [...new Set(acl.split(/\r?\n/).filter(Boolean))];
    const allowed = (r) =>
      /^(NT AUTHORITY\\SYSTEM|BUILTIN\\Administrators) /.test(r) ||
      r.startsWith((process.env.USERDOMAIN ?? "") + "\\" + (process.env.USERNAME ?? "") + " ");
    const others = rules.filter((r) => !allowed(r));
    const inherited = rules.filter((r) => r.endsWith("inherited=True")).length;
    // The account names of this machine stay out of the report: only their kind is kept.
    const shown = (r) =>
      r
        .replace(/^S-1-5-21-[\d-]+/, "<a local account SID>")
        .replace(/^[^\\ ]+\\(?=\S)/, "<machine>\\")
        .replace("<machine>\\" + (process.env.USERNAME ?? "\u0000"), "<machine>\\<user>");
    it.check(
      "the host's private key files are private: no access for anyone but the user, SYSTEM and Administrators",
      others.length === 0,
      { otherPrincipals: [] },
      {
        files: keyFiles.length,
        rules: rules.length,
        inherited,
        otherPrincipals: others.map(shown),
      },
    );
    if (others.length)
      it.finding(
        "P2",
        "The host's private key files are readable by whoever the data folder lets in",
        {
          repro:
            "Start LEMON once, then run Get-Acl on <data>\\host\\identity\\peer.key and <data>\\host\\local\\identity\\peer.key.",
          evidence: {
            inherited: inherited + " of " + rules.length,
            otherPrincipals: others.map(shown),
          },
          effect:
            "LEMON gives the key files no ACL of their own on Windows (docs/remote.md: 'On Windows the only check is that the root is not a reparse point', 'Windows ACLs are not checked'). On this machine the user profile grants a local group of sandbox accounts read access, so that group can read the host's X25519 private key, also in the default %APPDATA%\\LEMON. Nothing is sent anywhere. Way around: remove inherited access from the data folder by hand (icacls /inheritance:r and grant the user only).",
        },
      );
    // docs/install.md: "The host gives its key files ... an access list of their own: full control
    // for you, SYSTEM and Administrators, and no inherited entry." docs/remote.md adds "the user as
    // owner". Read per file: the owner and every rule.
    const lists = keyAccessLists(keyFiles);
    const me = ((process.env.USERDOMAIN ?? "") + "\\" + (process.env.USERNAME ?? "")).toLowerCase();
    const principal = (who) =>
      who.toLowerCase() === me
        ? "user"
        : /^NT AUTHORITY\\SYSTEM$/i.test(who)
          ? "SYSTEM"
          : /^BUILTIN\\Administrators$/i.test(who)
            ? "Administrators"
            : "other";
    const perFile = lists.map((l) => {
      const full = new Set(
        l.rules
          .filter((r) => r.type === "Allow" && /FullControl/.test(r.rights))
          .map((r) => principal(r.who)),
      );
      return {
        file: l.file,
        owner: principal(l.owner),
        rules: l.rules.length,
        inherited: l.rules.filter((r) => r.inherited).length,
        others: l.rules.filter((r) => principal(r.who) === "other").map((r) => shown(r.who)),
        fullControl: ["user", "SYSTEM", "Administrators"].filter((p) => full.has(p)),
      };
    });
    const ownLists =
      keyFiles.length >= 2 &&
      perFile.length === keyFiles.length &&
      perFile.every(
        (f) =>
          f.owner === "user" &&
          f.inherited === 0 &&
          f.others.length === 0 &&
          f.fullControl.length === 3,
      );
    it.check(
      "each private key file has an access list of its own: full control for the user, SYSTEM and Administrators, the user as owner, no inherited entry (docs/install.md)",
      ownLists,
      {
        files: ">= 2",
        owner: "user",
        inherited: 0,
        others: [],
        fullControl: ["user", "SYSTEM", "Administrators"],
      },
      perFile,
    );
    if (!ownLists && !others.length)
      it.finding("P2", "A key file of the host lacks the access list docs/install.md describes", {
        repro:
          "Start LEMON once, then run Get-Acl on <data>\\host\\identity\\peer.key and <data>\\host\\local\\identity\\peer.key and read Owner and Access.",
        evidence: perFile,
        effect:
          "docs/install.md: full control for the user, SYSTEM and Administrators and no inherited entry; docs/remote.md: the user as owner.",
      });
  } finally {
    await quit(run);
  }
  return it.settle();
}
