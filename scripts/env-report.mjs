#!/usr/bin/env node
// Print one JSON object that describes the measuring machine, for performance records.
// Dependency-free. Optional probes that fail yield null; the exit code is always 0.
// It never prints host names, user names, home paths, serial numbers, IP addresses or
// environment variables.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { arch, cpus, homedir, platform, release, totalmem, version as osVersion } from "node:os";
import { delimiter, join } from "node:path";

const isWindows = platform() === "win32";

// Rust tools live in ~/.cargo/bin, which may not be on PATH (verify.mjs does the same).
const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const cargoBin = join(homedir(), ".cargo", "bin");
if (existsSync(cargoBin)) env[pathKey] = cargoBin + delimiter + (env[pathKey] ?? "");

function run(command, args, timeout = 15000) {
  try {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      env,
      timeout,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      // On Windows, npm is a .cmd shim and needs a shell; the arguments are fixed literals.
      shell: isWindows && command === "npm",
    });
    if (result.error || result.status !== 0) return null;
    const text = String(result.stdout ?? "").trim();
    return text || null;
  } catch {
    return null;
  }
}

function toolVersion(command, args, pattern) {
  const out = run(command, args);
  if (!out) return null;
  const match = pattern.exec(out.split(/\r?\n/)[0]);
  return match ? match[1] : null;
}

function powershell(script) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const flags = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
  return run("powershell.exe", flags, 30000) ?? run("pwsh", flags, 30000);
}

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function asList(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function windowsBuild() {
  const out = run("cmd.exe", ["/d", "/c", "ver"]);
  const match = out && /(\d+\.\d+\.(\d+)(?:\.(\d+))?)/.exec(out);
  if (match) return match[3] ? match[2] + "." + match[3] : match[2];
  const fallback = /^\d+\.\d+\.(\d+)/.exec(release());
  return fallback ? fallback[1] : null;
}

function linuxDistro() {
  const out = run("sh", ["-c", "cat /etc/os-release"]);
  if (!out) return null;
  const pretty = /^PRETTY_NAME="?([^"\n]*)"?$/m.exec(out);
  return pretty ? pretty[1] : null;
}

function windowsGpu() {
  const script =
    "Get-CimInstance Win32_VideoController | " +
    "Select-Object Name, CurrentHorizontalResolution, CurrentVerticalResolution, AdapterRAM | " +
    "ConvertTo-Json -Compress";
  const controllers = asList(parseJson(powershell(script))).filter((c) => c && c.Name);
  if (!controllers.length) return null;
  // Prefer an adapter that is actively driving a display, then the one with the most memory.
  const ranked = [...controllers].sort((a, b) => {
    const active = (c) => (c.CurrentHorizontalResolution > 0 ? 1 : 0);
    return active(b) - active(a) || (b.AdapterRAM ?? 0) - (a.AdapterRAM ?? 0);
  });
  return String(ranked[0].Name).trim() || null;
}

function linuxGpu() {
  const lspci = run("lspci", []);
  if (lspci) {
    const lines = lspci
      .split(/\r?\n/)
      .filter((l) => /VGA compatible|3D controller|Display controller/i.test(l));
    const pick = lines.find((l) => /VGA compatible|3D controller/i.test(l)) ?? lines[0];
    if (pick) {
      const name = pick.replace(/^\S+\s+[^:]+:\s*/, "").replace(/\s*\(rev [0-9a-f]+\)\s*$/i, "");
      if (name) return name;
    }
  }
  const glx = run("glxinfo", ["-B"]);
  const renderer = glx && /OpenGL renderer string:\s*(.+)/.exec(glx);
  return renderer ? renderer[1].trim() : null;
}

function windowsScale() {
  // Primary-screen DPI as seen by a DPI-aware process; 96 DPI is a scale factor of 1.
  const script = [
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class LemonDpi {",
    '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    '  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);',
    '  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr hDC, int index);',
    "  public static int Dpi() {",
    "    SetProcessDPIAware();",
    "    IntPtr dc = GetDC(IntPtr.Zero);",
    "    int dpi = GetDeviceCaps(dc, 88);",
    "    ReleaseDC(IntPtr.Zero, dc);",
    "    return dpi;",
    "  }",
    "}",
    "'@",
    "[LemonDpi]::Dpi()",
  ].join("\n");
  const dpi = Number.parseInt(powershell(script) ?? "", 10);
  return dpi > 0 ? Math.round((dpi / 96) * 100) / 100 : null;
}

function linuxScale() {
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return null;
  const gdk = Number.parseFloat(process.env.GDK_SCALE ?? "");
  if (gdk > 0) return gdk;
  const out = run("gsettings", ["get", "org.gnome.desktop.interface", "scaling-factor"]);
  const match = out && /(\d+)\s*$/.exec(out);
  const factor = match ? Number.parseInt(match[1], 10) : 0;
  return factor > 0 ? factor : null;
}

function safely(probe) {
  try {
    return probe() ?? null;
  } catch {
    return null;
  }
}

const os = platform();
const cpuList = cpus();
const report = {
  platform: os,
  os: {
    release: release(),
    build: safely(() => (isWindows ? windowsBuild() : null)),
    version: safely(() => osVersion()),
    distro: safely(() => (os === "linux" ? linuxDistro() : null)),
  },
  arch: arch(),
  cpu: {
    model: cpuList.length ? cpuList[0].model.trim() : null,
    logicalCores: cpuList.length || null,
  },
  memoryGiB: Math.round((totalmem() / 1024 ** 3) * 100) / 100,
  node: process.versions.node,
  npm: safely(() => toolVersion("npm", ["--version"], /^(\S+)/)),
  git: safely(() => toolVersion("git", ["--version"], /git version (\S+)/)),
  cargo: safely(() => toolVersion("cargo", ["--version"], /^cargo (\S+)/)),
  rustc: safely(() => toolVersion("rustc", ["--version"], /^rustc (\S+)/)),
  gpu: safely(() => (isWindows ? windowsGpu() : os === "linux" ? linuxGpu() : null)),
  screenScale: safely(() => (isWindows ? windowsScale() : os === "linux" ? linuxScale() : null)),
};

console.log(JSON.stringify(report));
process.exit(0);
