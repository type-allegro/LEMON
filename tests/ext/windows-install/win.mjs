// What tests/ext/windows-install.mjs asks Windows: its version, the processes of the run, the place
// of the run's window, and the lock that keeps two runs with real sessions apart. Every process it
// ends was started by the run: it is one of the run's own children, or its command line names a
// folder of the run and it is younger than the run.
import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { sleep } from "./cdp.mjs";

/** Runs a PowerShell script; values travel in the environment, never in the command line. */
export function powershell(script, values = {}, ms = 180_000) {
  const run = spawnSync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: ms,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...values },
    },
  );
  if (run.status !== 0)
    throw new Error(`PowerShell exited ${run.status}: ${(run.stderr ?? "").trim().slice(0, 400)}`);
  return run.stdout;
}

/** "Windows 10 Pro 22H2, build 19045.5737, x64". */
export function windowsVersion() {
  return powershell(
    `$v = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
     $o = Get-CimInstance Win32_OperatingSystem
     "$($o.Caption -replace '^Microsoft ', '') $($v.DisplayVersion), build $($v.CurrentBuild).$($v.UBR), $($env:PROCESSOR_ARCHITECTURE)"`,
  ).trim();
}

/** Every process: `{ pid, parent, name, path, command, started }` (`started` in ms). */
export function processes() {
  const text = powershell(
    `[Console]::OutputEncoding = [Text.Encoding]::UTF8
     Get-CimInstance Win32_Process | ForEach-Object {
       $at = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
       "$($_.ProcessId)\`t$($_.ParentProcessId)\`t$at\`t$($_.Name)\`t$($_.ExecutablePath)\`t$($_.CommandLine -replace '[\\r\\n\\t]+', ' ')"
     }`,
  );
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, parent, started, name, path, ...command] = line.split("\t");
      return {
        pid: Number(pid),
        parent: Number(parent),
        started: Number(started),
        name,
        path,
        command: command.join(" "),
      };
    });
}

/**
 * The processes of the run in a snapshot: those whose command line names one of its folders, and
 * the children of `roots` and of those, all started since the run began. This process and what it
 * runs in are never among them.
 */
export function ownProcesses(all, { folders, roots = [], since }) {
  const young = all.filter((p) => p.started >= since && p.pid !== process.pid);
  const names = folders.map((f) => f.toLowerCase());
  const own = new Map();
  for (const p of young)
    if (roots.includes(p.pid) || names.some((n) => p.command.toLowerCase().includes(n)))
      own.set(p.pid, p);
  for (let size = -1; size !== own.size;) {
    size = own.size;
    for (const p of young) {
      const parent = own.get(p.parent);
      // A process ID is used again: a child is never older than its parent.
      if (parent && !own.has(p.pid) && p.started >= parent.started) own.set(p.pid, p);
    }
  }
  // The PowerShell that took the snapshot, and its console, are children of this process.
  const taken = new Set(
    all.filter((p) => p.parent === process.pid && !roots.includes(p.pid)).map((p) => p.pid),
  );
  return [...own.values()].filter((p) => !(taken.has(p.pid) && /^powershell/i.test(p.name)));
}

export function stop(list) {
  for (const p of list) {
    try {
      process.kill(p.pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const USER32 = `Add-Type -Namespace Lemon -Name U -MemberDefinition @'
  public delegate bool Each(System.IntPtr window, System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(Each each, System.IntPtr value);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr window, out uint pid);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetWindowTextLength(System.IntPtr window);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetWindowPos(System.IntPtr window, System.IntPtr after, int x, int y, int w, int h, uint flags);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr window, uint message, System.IntPtr w, System.IntPtr l);
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
[void][Lemon.U]::SetProcessDPIAware()
$found = New-Object System.Collections.ArrayList
$each = [Lemon.U+Each]{ param($w, $v) $p = [uint32]0; [void][Lemon.U]::GetWindowThreadProcessId($w, [ref]$p)
  if ($p -eq [uint32]$env:LEMON_PID -and [Lemon.U]::IsWindowVisible($w) -and [Lemon.U]::GetWindowTextLength($w) -gt 0) { [void]$found.Add($w) }; $true }
[void][Lemon.U]::EnumWindows($each, [IntPtr]::Zero)
`;

/**
 * Gives the window of a process this size and puts it under every other window, without giving it
 * the focus (HWND_BOTTOM, SWP_NOACTIVATE): the person at the machine keeps their own window.
 */
export function placeWindow(pid, width, height) {
  return Number(
    powershell(
      USER32 +
        `foreach ($w in $found) { [void][Lemon.U]::SetWindowPos($w, [IntPtr]1, 0, 0, ${width}, ${height}, 0x10) }
         $found.Count`,
      { LEMON_PID: String(pid) },
    ).trim(),
  );
}

/** Closes the window of a process as its close button does (WM_CLOSE). */
export function closeWindow(pid) {
  powershell(
    USER32 +
      `foreach ($w in $found) { [void][Lemon.U]::PostMessage($w, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }`,
    { LEMON_PID: String(pid) },
  );
}

/**
 * Takes the lock file, waiting up to `ms` for a run that holds it. A lock of this command whose
 * process is gone is taken over; any other lock is another program's and stays. Returns `release`.
 */
export async function takeLock(file, log, ms = 10 * 60_000) {
  const end = Date.now() + ms;
  const mine = JSON.stringify({ tool: "tests/ext/windows-install.mjs", pid: process.pid });
  for (let told = false; ; told = true) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, mine + "\n");
      closeSync(fd);
      return () => {
        try {
          if (readFileSync(file, "utf8").trim() === mine) rmSync(file, { force: true });
        } catch {
          // Gone already.
        }
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    let holder = null;
    try {
      holder = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // Another program's lock, or one that is just being written.
    }
    if (holder?.tool === "tests/ext/windows-install.mjs" && !alive(holder.pid)) {
      log("The lock is of an earlier run of this command that is gone: taking it over.");
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() > end) throw new Error("Another run with real sessions holds the lock.");
    if (!told) log("Another run with real sessions holds the lock: waiting for it.");
    await sleep(2000);
  }
}
