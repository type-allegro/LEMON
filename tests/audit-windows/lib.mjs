// Shared helpers of the Windows audit: unpack the archive into a fresh folder, start the unpacked
// program with its own profile and data folder, drive it, and read processes and sockets.
// Nothing here talks to a model or to the network. Every app gets LEMON_EXTERNAL_PROVIDERS=off.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const windows = process.platform === "win32";
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const sha256File = (file) => sha256(readFileSync(file));
export { delay };

/** Run Windows PowerShell with UTF-8 output. Values go in through the environment, never the text. */
export function powershell(script, env = {}, timeout = 120000) {
  // A PSModulePath inherited from PowerShell 7 hides the modules of Windows PowerShell 5.1.
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (key.toLowerCase() === "psmodulepath") delete base[key];
  const run = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " + script,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      env: { ...base, ...env },
    },
  );
  return { code: run.status, out: run.stdout ?? "", err: run.stderr ?? "" };
}

/** Every process of the machine: { pid, ppid, exe, line, created }. created is Unix ms. */
export function processTable() {
  const run = powershell(
    "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { " +
      "@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; exe = $_.ExecutablePath; " +
      "line = $_.CommandLine; created = if ($_.CreationDate) { " +
      "[long](([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()) } else { 0 } } })",
  );
  try {
    return JSON.parse(run.out).map((p) => ({
      pid: p.pid,
      ppid: p.ppid,
      exe: p.exe ?? "",
      line: p.line ?? "",
      created: p.created ?? 0,
    }));
  } catch {
    throw new Error("The process list could not be read: " + run.err.slice(0, 300));
  }
}

const plain = (text) => String(text).replaceAll('"', "").toLowerCase();

/** Processes whose program or command line names a folder of this box. */
export function boxProcesses(box, table = processTable()) {
  const top = plain(box.top);
  return table.filter(
    (p) => p.pid !== process.pid && (plain(p.exe).includes(top) || plain(p.line).includes(top)),
  );
}
export const hostServes = (box, table) =>
  boxProcesses(box, table).filter((p) => /lemon-host\.exe/i.test(p.exe) && / serve /.test(p.line));
export const standIns = (box, table) =>
  boxProcesses(box, table).filter(
    (p) => /lemon-host\.exe/i.test(p.exe) && / stand-in/.test(p.line),
  );
export const bridges = (box, table) =>
  boxProcesses(box, table).filter((p) => /lemon-host\.exe/i.test(p.exe) && / client /.test(p.line));
export const appProcesses = (box, table) =>
  boxProcesses(box, table).filter((p) => /LEMON\.exe$/i.test(p.exe));

/** TCP connections and UDP endpoints owned by the given process IDs. */
export function sockets(pids) {
  if (!pids.length) return { tcp: [], udp: [] };
  const run = powershell(
    "$p = @(" +
      pids.map(Number).join(",") +
      "); " +
      "$t = @(Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $p -contains [int]$_.OwningProcess } | " +
      "ForEach-Object { @{ pid = [int]$_.OwningProcess; local = $_.LocalAddress + ':' + $_.LocalPort; " +
      "remote = $_.RemoteAddress + ':' + $_.RemotePort; state = [string]$_.State } }); " +
      "$u = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object { $p -contains [int]$_.OwningProcess } | " +
      "ForEach-Object { @{ pid = [int]$_.OwningProcess; local = $_.LocalAddress + ':' + $_.LocalPort } }); " +
      "ConvertTo-Json -Compress -Depth 4 @{ tcp = $t; udp = $u }",
  );
  try {
    const parsed = JSON.parse(run.out);
    return { tcp: parsed.tcp ?? [], udp: parsed.udp ?? [] };
  } catch {
    throw new Error("The socket list could not be read: " + run.err.slice(0, 300));
  }
}

/** Visible top-level windows of the given processes: [{ pid, cls, title }]. */
export function windowsOf(pids) {
  const run = powershell(
    "Add-Type -Namespace Audit -Name Win -MemberDefinition '" +
      "public delegate bool Visit(IntPtr w, IntPtr l);" +
      '[DllImport("user32.dll")] public static extern bool EnumWindows(Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);' +
      '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, System.Text.StringBuilder b, int n);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr w, System.Text.StringBuilder b, int n);' +
      "'; $wanted = @(" +
      pids.map(Number).join(",") +
      "); $found = New-Object System.Collections.ArrayList; " +
      "$visit = [Audit.Win+Visit]{ param($w, $l) $p = [uint32]0; [void][Audit.Win]::GetWindowThreadProcessId($w, [ref]$p); " +
      "if (($wanted -contains [int]$p) -and [Audit.Win]::IsWindowVisible($w)) { $c = New-Object System.Text.StringBuilder 256; $t = New-Object System.Text.StringBuilder 512; " +
      "[void][Audit.Win]::GetClassName($w, $c, 256); [void][Audit.Win]::GetWindowText($w, $t, 512); " +
      "[void]$found.Add(@{ pid = [int]$p; cls = $c.ToString(); title = $t.ToString() }) }; $true }; " +
      "[void][Audit.Win]::EnumWindows($visit, [IntPtr]::Zero); ConvertTo-Json -Compress -InputObject @($found)",
  );
  try {
    return JSON.parse(run.out || "[]");
  } catch {
    return [{ error: run.err.slice(0, 200) }];
  }
}

/**
 * Press one key in the page window of the given processes as Windows delivers a key: WM_KEYDOWN,
 * then WM_KEYUP, posted to the Chrome_RenderWidgetHostHWND inside each visible top-level window
 * (no focus needed). A key sent through the page (Playwright's keyboard, CDP) does not pass
 * Electron's before-input-event, which is where the "LEMON could not start" window listens for
 * Escape. Resolves the process IDs reached.
 */
export function pressKey(pids, vk = 0x1b) {
  const run = powershell(
    "Add-Type -Namespace Audit -Name Keys -MemberDefinition '" +
      "public delegate bool Visit(IntPtr w, IntPtr l);" +
      '[DllImport("user32.dll")] public static extern bool EnumWindows(Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);' +
      '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, System.Text.StringBuilder b, int n);' +
      '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);' +
      "'; $wanted = @(" +
      pids.map(Number).join(",") +
      "); $tops = New-Object System.Collections.ArrayList; $reached = New-Object System.Collections.ArrayList; " +
      "$visit = [Audit.Keys+Visit]{ param($w, $l) $p = [uint32]0; [void][Audit.Keys]::GetWindowThreadProcessId($w, [ref]$p); " +
      "if (($wanted -contains [int]$p) -and [Audit.Keys]::IsWindowVisible($w)) { [void]$tops.Add(@($w, [int]$p)) }; $true }; " +
      "[void][Audit.Keys]::EnumWindows($visit, [IntPtr]::Zero); " +
      "foreach ($t in $tops) { $script:owner = $t[1]; " +
      "$child = [Audit.Keys+Visit]{ param($w, $l) $c = New-Object System.Text.StringBuilder 256; [void][Audit.Keys]::GetClassName($w, $c, 256); " +
      "if ($c.ToString() -eq 'Chrome_RenderWidgetHostHWND') { " +
      "[void][Audit.Keys]::PostMessage($w, 0x0100, [IntPtr][int]$env:AUDIT_VK, [IntPtr]0x00010001); " +
      "[void][Audit.Keys]::PostMessage($w, 0x0101, [IntPtr][int]$env:AUDIT_VK, [IntPtr]0xC0010001); [void]$reached.Add($script:owner) }; $true }; " +
      "[void][Audit.Keys]::EnumChildWindows($t[0], $child, [IntPtr]::Zero) }; " +
      "ConvertTo-Json -Compress -InputObject @($reached)",
    { AUDIT_VK: String(vk) },
  );
  try {
    return JSON.parse(run.out || "[]");
  } catch {
    return [];
  }
}

/**
 * Fill the file name of a native Save dialog of the given processes and press Save, with Win32
 * messages (no focus needed): the Edit with control ID 1001 gets the text, the button with ID 1
 * a click. Resolves what the dialog suggested and whether Save was pressed.
 */
export function saveDialog(pids, file) {
  const run = powershell(
    "Add-Type -Namespace Audit -Name Save -MemberDefinition '" +
      "public delegate bool Visit(IntPtr w, IntPtr l);" +
      '[DllImport("user32.dll")] public static extern bool EnumWindows(Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr p, Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);' +
      '[DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr w);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, System.Text.StringBuilder b, int n);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr w, System.Text.StringBuilder b, int n);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr w, uint m, IntPtr a, string b);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr w, uint m, IntPtr a, System.Text.StringBuilder b);' +
      '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);' +
      "'; $wanted = @(" +
      pids.map(Number).join(",") +
      "); $out = @{ found = $false }; $dialogs = New-Object System.Collections.ArrayList; " +
      "$visit = [Audit.Save+Visit]{ param($w, $l) $p = [uint32]0; [void][Audit.Save]::GetWindowThreadProcessId($w, [ref]$p); " +
      "if ($wanted -contains [int]$p) { $c = New-Object System.Text.StringBuilder 64; [void][Audit.Save]::GetClassName($w, $c, 64); if ($c.ToString() -eq '#32770') { [void]$dialogs.Add($w) } }; $true }; " +
      "[void][Audit.Save]::EnumWindows($visit, [IntPtr]::Zero); " +
      "foreach ($d in $dialogs) { $out.found = $true; $t = New-Object System.Text.StringBuilder 512; [void][Audit.Save]::GetWindowText($d, $t, 512); $out.title = $t.ToString(); " +
      "$script:edit = [IntPtr]::Zero; $script:ok = [IntPtr]::Zero; " +
      "$child = [Audit.Save+Visit]{ param($w, $l) $c = New-Object System.Text.StringBuilder 64; [void][Audit.Save]::GetClassName($w, $c, 64); $id = [Audit.Save]::GetDlgCtrlID($w); " +
      "if ($c.ToString() -eq 'Edit' -and $id -eq 1001) { $script:edit = $w }; if ($c.ToString() -eq 'Button' -and $id -eq 1) { $script:ok = $w }; $true }; " +
      "[void][Audit.Save]::EnumChildWindows($d, $child, [IntPtr]::Zero); " +
      "if ($script:edit -ne [IntPtr]::Zero) { $b = New-Object System.Text.StringBuilder 1024; [void][Audit.Save]::SendMessage($script:edit, 0x000D, [IntPtr]1024, $b); $out.suggested = $b.ToString(); " +
      "[void][Audit.Save]::SendMessage($script:edit, 0x000C, [IntPtr]::Zero, $env:AUDIT_SAVE); Start-Sleep -Milliseconds 300; " +
      "if ($script:ok -ne [IntPtr]::Zero) { [void][Audit.Save]::PostMessage($script:ok, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero); $out.saved = $true } } }; " +
      "ConvertTo-Json -Compress $out",
    { AUDIT_SAVE: file },
  );
  try {
    return JSON.parse(run.out);
  } catch {
    return { error: run.err.slice(0, 300) };
  }
}

/** Close a native dialog of a process by sending it WM_CLOSE (the Escape key of a person). */
export function closeDialogs(pids) {
  powershell(
    "Add-Type -Namespace Audit -Name Close -MemberDefinition '" +
      "public delegate bool Visit(IntPtr w, IntPtr l);" +
      '[DllImport("user32.dll")] public static extern bool EnumWindows(Visit v, IntPtr l);' +
      '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w, out uint p);' +
      '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, System.Text.StringBuilder b, int n);' +
      '[DllImport("user32.dll")] public static extern IntPtr PostMessage(IntPtr w, uint m, IntPtr a, IntPtr b);' +
      "'; $wanted = @(" +
      pids.map(Number).join(",") +
      "); $visit = [Audit.Close+Visit]{ param($w, $l) $p = [uint32]0; [void][Audit.Close]::GetWindowThreadProcessId($w, [ref]$p); " +
      "if ($wanted -contains [int]$p) { $c = New-Object System.Text.StringBuilder 256; [void][Audit.Close]::GetClassName($w, $c, 256); " +
      "if ($c.ToString() -eq '#32770') { [void][Audit.Close]::PostMessage($w, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) } }; $true }; " +
      "[void][Audit.Close]::EnumWindows($visit, [IntPtr]::Zero)",
  );
}

/** End a process and everything it started. */
export function killTree(pid) {
  spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
}
/** End one process only, as a crash would. */
export function killOne(pid) {
  spawnSync("taskkill", ["/PID", String(pid), "/F"], { stdio: "ignore", windowsHide: true });
}

/** Everything under a folder: relative path with "/" -> { size, sha } for files. */
export function snapshot(folder, base = folder, out = {}) {
  if (!existsSync(folder)) return out;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const rel = relative(base, path).split(sep).join("/");
    if (entry.isDirectory()) {
      out[rel + "/"] = { dir: true };
      snapshot(path, base, out);
    } else {
      try {
        const bytes = readFileSync(path);
        out[rel] = { size: bytes.length, sha: sha256(bytes) };
      } catch (error) {
        out[rel] = { error: String(error.code ?? error) };
      }
    }
  }
  return out;
}
/** Files of a folder as [relative path, absolute path]. */
export function filesUnder(folder) {
  const found = [];
  if (!existsSync(folder)) return found;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else found.push(path);
  }
  return found;
}

/**
 * A fresh folder under the system temporary folder whose path has a space and non-ASCII
 * characters. home is the profile the app sees, data the data folder inside it.
 */
export function makeBox(label = "box") {
  const top = mkdtempSync(join(tmpdir(), "lemon-audit5-" + label + "-"));
  const dir = join(top, "LEMON 감사 é");
  const box = {
    top,
    dir,
    home: join(dir, "home"),
    tmp: join(dir, "tmp"),
    app: join(dir, "app"),
    stage: null,
    start: null,
    manifest: null,
  };
  box.data = join(box.home, "LEMON data");
  box.host = join(box.data, "host");
  for (const folder of [box.home, box.tmp, box.app]) mkdirSync(folder, { recursive: true });
  for (const sub of ["AppData/Roaming", "AppData/Local"])
    mkdirSync(join(box.home, sub), { recursive: true });
  return box;
}

/**
 * Unpack the zip as Windows does it (System.IO.Compression, the code behind Extract All). The
 * paths go in through the environment: the console code page would lose the Korean letters.
 */
export function unpack(archive, box) {
  const run = powershell(
    "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
      "[System.IO.Compression.ZipFile]::ExtractToDirectory($env:AUDIT_ZIP, $env:AUDIT_DEST)",
    { AUDIT_ZIP: archive, AUDIT_DEST: box.app },
    600000,
  );
  if (run.code !== 0)
    throw new Error("The archive could not be unpacked: " + run.err.slice(0, 400));
  const [name] = readdirSync(box.app);
  box.stage = join(box.app, name);
  box.manifest = JSON.parse(readFileSync(join(box.stage, "lemon-build.json"), "utf8"));
  box.start = join(box.stage, box.manifest.start);
  return box;
}

/**
 * The environment of an app of this box. Minimal on purpose: no PATH entry outside Windows, no
 * agent login variables, the profile and temporary folders inside the box.
 */
export function appEnv(box, extra = {}, { dataDir = true } = {}) {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const env = {
    SystemRoot: root,
    SystemDrive: process.env.SystemDrive ?? "C:",
    windir: root,
    ComSpec: join(root, "System32", "cmd.exe"),
    PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
    PATH: [
      join(root, "System32"),
      root,
      join(root, "System32", "Wbem"),
      join(root, "System32", "WindowsPowerShell", "v1.0"),
    ].join(";"),
    OS: "Windows_NT",
    PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE ?? "AMD64",
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS ?? "4",
    USERNAME: process.env.USERNAME ?? "",
    USERPROFILE: box.home,
    HOMEDRIVE: box.home.slice(0, 2),
    HOMEPATH: box.home.slice(2),
    APPDATA: join(box.home, "AppData", "Roaming"),
    LOCALAPPDATA: join(box.home, "AppData", "Local"),
    TEMP: box.tmp,
    TMP: box.tmp,
    LEMON_EXTERNAL_PROVIDERS: "off",
  };
  if (dataDir) env.LEMON_DATA_DIR = box.data;
  return { ...env, ...extra, LEMON_EXTERNAL_PROVIDERS: "off" };
}

let electronModule = null;
async function electron() {
  electronModule ??= (await import("playwright"))._electron;
  return electronModule;
}

/** Start the unpacked program. Resolves { app, page, child, env }. */
export async function launch(
  box,
  { env = {}, dataDir = true, args = [], ready = true, timeout = 60000 } = {},
) {
  const _electron = await electron();
  const fullEnv = appEnv(box, env, { dataDir });
  const app = await _electron.launch({
    executablePath: box.start,
    chromiumSandbox: true,
    args,
    cwd: box.tmp,
    timeout,
    env: fullEnv,
  });
  const child = app.process();
  const page = await app.firstWindow({ timeout });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.detach();
  if (ready) await waitConnected(page, timeout);
  return { app, page, child, env: fullEnv, box };
}
export async function waitConnected(page, timeout = 60000) {
  await page.waitForFunction(
    () => document.querySelector("footer.statusbar")?.textContent?.includes("Connected"),
    undefined,
    { timeout },
  );
}

/** Close the app through its own quit path, then wait until its processes are gone. */
export async function quit(run, { waitHostGone = true } = {}) {
  const gone = new Promise((done) => {
    if (run.child.exitCode !== null) done();
    else run.child.once("exit", done);
  });
  await run.app.close().catch(() => {});
  await Promise.race([gone, delay(20000)]);
  const end = Date.now() + 20000;
  for (;;) {
    const left = boxProcesses(run.box).filter(
      (p) => waitHostGone || !(/lemon-host/i.test(p.exe) && / serve /.test(p.line)),
    );
    if (!left.length) return [];
    if (Date.now() > end) return left;
    await delay(300);
  }
}

/** One bridge call from the page: the reply envelope. */
export function call(page, method, params = {}, options) {
  return page.evaluate(([m, p, o]) => window.lemon.call(m, p, o), [method, params, options]);
}
/** The result of a call that must succeed. */
export async function result(page, method, params = {}, options) {
  const reply = await call(page, method, params, options);
  if (!reply || !reply.ok)
    throw new Error(method + " was refused: " + JSON.stringify(reply?.error ?? reply));
  return reply.result;
}

export async function waitFor(what, test, ms = 20000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting for " + what);
    await delay(step);
  }
}

/** Stop every process of a box and delete it. */
export async function disposeBox(box, keep = false) {
  for (let round = 0; round < 3; round++) {
    const left = boxProcesses(box);
    if (!left.length) break;
    for (const p of left) killTree(p.pid);
    await delay(800);
  }
  if (keep) return;
  for (let i = 0; i < 20 && existsSync(box.top); i++) {
    try {
      rmSync(box.top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      await delay(500);
    }
  }
}

/** Sizes of a folder tree in bytes. */
export function treeBytes(folder) {
  return filesUnder(folder).reduce((sum, f) => sum + statSync(f).size, 0);
}

/** Text forms of a secret or a path to look for in bytes. */
export function needles(text) {
  const forms = new Set([text]);
  forms.add(text.replaceAll("\\", "/"));
  forms.add(text.replaceAll("\\", "\\\\"));
  forms.add(text.toLowerCase());
  return [...forms].filter((f) => f.length >= 4);
}
/** Which needles occur in a buffer, read as UTF-8 and as UTF-16LE. */
export function occurrences(buffer, list) {
  const utf8 = buffer.toString("utf8");
  const utf8Lower = utf8.toLowerCase();
  const utf16 = buffer.toString("utf16le").toLowerCase();
  return list.filter((n) => {
    const low = n.toLowerCase();
    return utf8.includes(n) || utf8Lower.includes(low) || utf16.includes(low);
  });
}

/** One recorded item of the audit. */
export class Item {
  constructor(number, title) {
    this.number = number;
    this.title = title;
    this.verdict = "NOT CHECKED";
    this.checks = [];
    this.findings = [];
    this.notes = [];
    this.startedAt = Date.now();
    Item.last = this;
  }
  /** One expectation: what was done, what was expected, what was seen. */
  check(name, ok, expected, seen) {
    this.checks.push({ name, ok: !!ok, expected, seen });
    console.log("  " + (ok ? "ok  " : "BAD ") + this.number + " " + name);
    return !!ok;
  }
  note(text) {
    this.notes.push(text);
  }
  finding(severity, title, detail) {
    this.findings.push({ severity, title, ...detail });
    console.log("  FINDING " + severity + " " + this.number + " " + title);
  }
  settle(stopped) {
    if (stopped) {
      this.verdict = "NOT CHECKED";
      this.stopped = stopped;
    } else {
      this.verdict = this.checks.every((c) => c.ok) && !this.findings.length ? "PASS" : "FAIL";
    }
    this.ms = Date.now() - this.startedAt;
    return this;
  }
}
