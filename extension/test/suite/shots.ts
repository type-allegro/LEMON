// The one capture helper of the VS Code suites (docs/extension.md sections 5.5, 6.10, 6.13, 6.14 W15
// and 24.2). Every suite that saves a screenshot takes it here, when LEMON_TEST_SHOTS
// (LEMON_EXT_SHOTS of tests/ext/vscode.mjs) names a folder:
//
// - The themes of the mockups (section 1.4) and the two languages, each switched and waited for.
// - `capture` audits every LEMON webview on screen with docs/design/beta/audit.mjs, inside the
//   webview (./webviews.ts), then saves the VS Code window: X11 `import` on Linux, PrintWindow on
//   Windows. A shot that cannot be taken fails with the reason and never returns quietly: another
//   platform, no window, an empty file, a required webview not on screen, a webview still loading,
//   showing no text or showing another language, or a LEMON tree on screen that last served its
//   rows in another language, or an editor whose CodeLenses are still in the other language. The
//   findings of the audit go next to the PNG as <shot>.audit.json; they fail the summary check of
//   W15 after the run, so one run audits every screen.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import * as assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import * as vscode from "vscode";
import { activeApprovalsTree } from "../../src/approvals";
import { activeChangesView } from "../../src/changes";
import type { LemonApi } from "../../src/extension";
import { lensServed, type LensServed } from "../../src/editor";
import type { TreeServed } from "../../src/tree";
import type { AuditAnswer } from "../../webview/audit/protocol";
import { readProjectAnew } from "./hostRoot";
import { auditWebviews, type LemonView } from "./webviews";

export type { LemonView } from "./webviews";

const exec = promisify(execFile);

/** The folder of the screenshots; empty when none are asked for. */
export const shotsFolder = process.env.LEMON_TEST_SHOTS ?? "";
export const shotsWanted = (): boolean => shotsFolder !== "";
/** When this run of the suite began: the summary of W15 counts only what was written since. */
export const runStarted = Date.now();

/**
 * The themes of the mockups (docs/design/beta, section 1.4) by the key in the PNG names. The kind
 * is read when a theme is set, so the unit tests that import the waits of the suites can load this
 * module with a stand-in for vscode.
 */
export const THEMES = {
  dark: { name: "Dark 2026", kind: () => vscode.ColorThemeKind.Dark },
  light: { name: "Light 2026", kind: () => vscode.ColorThemeKind.Light },
  hc: { name: "Default High Contrast", kind: () => vscode.ColorThemeKind.HighContrast },
} as const;
export type ThemeKey = keyof typeof THEMES;
export const THEME_KEYS: readonly ThemeKey[] = ["dark", "light", "hc"];
export type ShotLanguage = "en" | "ko";
export const SHOT_LANGUAGES: readonly ShotLanguage[] = ["en", "ko"];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function waitUntil(
  label: string,
  probe: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await probe()) return;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Switches the color theme and waits until VS Code applied it: the extension host hears of every
 * theme change, of the same kind or not, after the workbench applied it. A theme that is already
 * the one in effect (VS Code's default is Dark 2026) changes nothing and sends no event.
 */
export async function setTheme(key: ThemeKey, timeoutMs = 8000): Promise<void> {
  const name = THEMES[key].name;
  const kind = THEMES[key].kind();
  const config = vscode.workspace.getConfiguration();
  if (
    config.get<string>("workbench.colorTheme") === name &&
    vscode.window.activeColorTheme.kind === kind
  ) {
    return;
  }
  let subscription: vscode.Disposable | undefined;
  const applied = new Promise<void>((resolve) => {
    subscription = vscode.window.onDidChangeActiveColorTheme((theme) => {
      if (theme.kind === kind) resolve();
    });
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await config.update("workbench.colorTheme", name, vscode.ConfigurationTarget.Global);
    await Promise.race([
      applied,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for the ${key} theme (${name}).`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    subscription?.dispose();
  }
}

/** Sets `lemon.language` and waits for LEMON to speak it. True when the language changed. */
export async function setLanguage(lemon: LemonApi, language: ShotLanguage): Promise<boolean> {
  const changed = lemon.l10n.language !== language;
  await vscode.workspace
    .getConfiguration()
    .update("lemon.language", language, vscode.ConfigurationTarget.Global);
  await waitUntil(`LEMON's language ${language}`, () => lemon.l10n.language === language);
  return changed;
}

/** The theme and language settings before the shots, to put back after them. */
export interface Look {
  theme: unknown;
  language: unknown;
}

export function currentLook(): Look {
  const config = vscode.workspace.getConfiguration();
  return {
    theme: config.inspect("workbench.colorTheme")?.globalValue,
    language: config.inspect("lemon.language")?.globalValue,
  };
}

export async function restoreLook(look: Look): Promise<void> {
  const config = vscode.workspace.getConfiguration();
  await config.update("lemon.language", look.language, vscode.ConfigurationTarget.Global);
  await config.update("workbench.colorTheme", look.theme, vscode.ConfigurationTarget.Global);
}

/**
 * Saves the window as it is in the three themes and both languages, <name>-<theme>-<lang>.png: a
 * screen of the real host that is no scene (./scenes.ts), such as an editor with its CodeLenses.
 * `show` brings what a switch of the look takes away. Nothing without LEMON_TEST_SHOTS.
 */
export async function captureLooks(
  lemon: LemonApi,
  name: string,
  show?: (language: ShotLanguage) => Promise<void>,
): Promise<void> {
  if (!shotsWanted()) return;
  const look = currentLook();
  try {
    for (const theme of THEME_KEYS) {
      await setTheme(theme);
      for (const language of SHOT_LANGUAGES) {
        await setLanguage(lemon, language);
        await show?.(language);
        await capture(lemon, `${name}-${theme}-${language}`, { views: [], language });
      }
    }
  } finally {
    await restoreLook(look);
  }
}

function unsupported(): Error {
  return new Error(
    `Screenshots are not supported on ${process.platform}: LEMON_TEST_SHOTS needs Linux (X11) or Windows.`,
  );
}

/** The newest visible VS Code X11 window. */
async function x11Window(): Promise<string> {
  let stdout = "";
  try {
    ({ stdout } = await exec("xdotool", ["search", "--onlyvisible", "--class", "code"]));
  } catch (error) {
    throw new Error(`No visible VS Code X11 window to save (xdotool search: ${message(error)}).`);
  }
  const id = stdout.trim().split("\n").filter(Boolean).at(-1);
  if (!id) throw new Error("No visible VS Code X11 window to save.");
  return id;
}

/**
 * Puts the VS Code window at 0,0 in 1600 × 1000, the size of the mockups, and waits until the X
 * server has it there. On Windows PrintWindow saves the window at the size it has.
 */
export async function sizeWindow(): Promise<void> {
  if (process.platform === "win32") return;
  if (process.platform !== "linux") throw unsupported();
  const id = await x11Window();
  await exec("xdotool", ["windowmove", id, "0", "0", "windowsize", id, "1600", "1000"]);
  let geometry = "";
  await waitUntil("the VS Code window at 0,0 in 1600 × 1000", async () => {
    ({ stdout: geometry } = await exec("xdotool", ["getwindowgeometry", "--shell", id]));
    return /\bWIDTH=1600\b/.test(geometry) && /\bHEIGHT=1000\b/.test(geometry);
  }).catch((error: Error) => {
    throw new Error(`${error.message} Last geometry: ${geometry.trim().replace(/\n/g, " ")}`);
  });
}

/**
 * The PowerShell that saves the window with PrintWindow (Windows), one for the whole run. Starting
 * PowerShell and compiling its window finder takes two seconds and more for each shot, so
 * `saveWindow` could compare only one pair of shots in its time; this one compiles the finder
 * once, then reads one output path per line (base64 of UTF-8) and answers one line for each: `0`
 * saved, `3` no window, `4` a window with no size, `5 <reason>` another failure. It ends when its
 * input closes, with the extension host at the latest. The window is this VS Code's: owned by a
 * process the extension host descends from (its main process), with the workspace folder in its
 * title. The windows of other runs on the same desktop have the same title.
 */
const PRINTER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  "Add-Type -AssemblyName System.Drawing",
  'Add-Type -TypeDefinition @"',
  "using System;",
  "using System.Runtime.InteropServices;",
  "using System.Text;",
  "public class LemonWin {",
  "  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }",
  "  public delegate bool EnumWindowsProc(IntPtr h, IntPtr lParam);",
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc p, IntPtr l);',
  '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);',
  '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
  '  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
  "  public static IntPtr Find(string needle, int[] owners) {",
  "    IntPtr match = IntPtr.Zero;",
  "    EnumWindows((h, l) => {",
  "      if (!IsWindowVisible(h)) return true;",
  "      uint pid; GetWindowThreadProcessId(h, out pid);",
  "      if (Array.IndexOf(owners, (int)pid) < 0) return true;",
  "      RECT r; if (!GetWindowRect(h, out r)) return true;",
  "      if (r.R - r.L < 400 || r.B - r.T < 300) return true;",
  "      var sb = new StringBuilder(512); GetWindowText(h, sb, sb.Capacity);",
  "      if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) { match = h; return false; }",
  "      return true;",
  "    }, IntPtr.Zero);",
  "    return match;",
  "  }",
  "}",
  '"@',
  "function Answer([string]$text) { [Console]::Out.WriteLine($text); [Console]::Out.Flush() }",
  // The processes this extension host descends from: its VS Code's main process owns the window.
  "$parents = @{}",
  "Get-CimInstance Win32_Process | ForEach-Object { $parents[[int]$_.ProcessId] = [int]$_.ParentProcessId }",
  "$owners = New-Object 'System.Collections.Generic.List[int]'",
  "$p = [int]$env:LEMON_SHOT_PID",
  "while ($p -gt 0 -and -not $owners.Contains($p)) { $owners.Add($p); if (-not $parents.ContainsKey($p)) { break }; $p = $parents[$p] }",
  "$owners = $owners.ToArray()",
  "Answer 'ready'",
  "while ($null -ne ($line = [Console]::In.ReadLine())) {",
  "  try {",
  "    $out = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))",
  "    $h = [LemonWin]::Find($env:LEMON_SHOT_NEEDLE, $owners)",
  "    if ($h -eq [IntPtr]::Zero) { Answer '3'; continue }",
  "    $r = New-Object LemonWin+RECT",
  "    [void][LemonWin]::GetWindowRect($h, [ref]$r)",
  "    $w = $r.R - $r.L; $hgt = $r.B - $r.T",
  "    if ($w -le 0 -or $hgt -le 0) { Answer '4'; continue }",
  "    $bmp = New-Object System.Drawing.Bitmap $w, $hgt",
  "    $g = [System.Drawing.Graphics]::FromImage($bmp)",
  "    $dc = $g.GetHdc()",
  "    [void][LemonWin]::PrintWindow($h, $dc, 2)",
  "    $g.ReleaseHdc($dc)",
  "    $g.Dispose()",
  "    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)",
  "    $bmp.Dispose()",
  "    Answer '0'",
  "  } catch {",
  "    Answer ('5 ' + ($_.Exception.Message -replace '\\s+', ' '))",
  "  }",
  "}",
].join("\r\n");

interface Printer {
  child: ChildProcess;
  /** The next line the PowerShell writes, or a rejection once it has ended. */
  next(): Promise<string>;
}

let printer: Promise<Printer> | undefined;

function startPrinter(needle: string): Promise<Printer> {
  const child = spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(PRINTER_SCRIPT, "utf16le").toString("base64"),
    ],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LEMON_SHOT_NEEDLE: needle, LEMON_SHOT_PID: String(process.pid) },
    },
  );
  let said = "";
  child.stderr?.on(
    "data",
    (chunk: Buffer) => (said = (said + chunk.toString("utf8")).slice(-2000)),
  );
  const lines: string[] = [];
  let waiting: { resolve: (line: string) => void; reject: (error: Error) => void } | undefined;
  let ended: Error | undefined;
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (waiting) {
      const { resolve } = waiting;
      waiting = undefined;
      resolve(line);
    } else lines.push(line);
  });
  const end = (why: string) => {
    if (printer && ended === undefined) printer = undefined;
    ended ??= new Error(`The PrintWindow PowerShell ended (${why}). ${said.trim()}`.trim());
    waiting?.reject(ended);
    waiting = undefined;
  };
  child.once("error", (error) => end(message(error)));
  child.once("exit", (code, signal) => end(`exit ${code ?? signal}`));
  child.stdin?.on("error", () => undefined);
  const next = (): Promise<string> => {
    const line = lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (ended) return Promise.reject(ended);
    return new Promise((resolve, reject) => (waiting = { resolve, reject }));
  };
  return next().then((first) => {
    if (first !== "ready") throw new Error(`The PrintWindow PowerShell said: ${first} ${said}`);
    return { child, next };
  });
}

/** The PrintWindow PowerShell of the run, started on first use. */
function windowPrinter(): Promise<Printer> {
  const needle = basename(process.env.LEMON_TEST_WORKSPACE ?? "");
  if (!needle) throw new Error("PrintWindow needs LEMON_TEST_WORKSPACE to find the window.");
  printer ??= startPrinter(needle);
  return printer;
}

/** Saves the window whose title names the workspace folder with PrintWindow (Windows). */
async function printWindow(out: string): Promise<void> {
  const needle = basename(process.env.LEMON_TEST_WORKSPACE ?? "");
  let answer: string;
  try {
    const { child, next } = await windowPrinter();
    child.stdin!.write(Buffer.from(out, "utf8").toString("base64") + "\n");
    answer = await next();
  } catch (error) {
    printer = undefined;
    throw new Error(`PrintWindow could not save the window: ${message(error)}`);
  }
  if (answer === "0") return;
  throw new Error(
    answer === "3"
      ? `No visible window of this VS Code whose title names ${needle}.`
      : answer === "4"
        ? `The VS Code window whose title names ${needle} has no size.`
        : `PrintWindow could not save the window: ${answer.replace(/^5 /, "")}`,
  );
}

/** The pixels of an 8-bit RGB or RGBA PNG without interlacing, as both X11 `import` and PrintWindow write. */
export function decodePng(data: Buffer): {
  width: number;
  height: number;
  channels: number;
  pixels: Buffer;
} {
  if (data.subarray(1, 4).toString() !== "PNG") throw new Error("not a PNG");
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= data.length;) {
    const length = data.readUInt32BE(at);
    const type = data.subarray(at + 4, at + 8).toString("latin1");
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, color, , , interlace] = [body[8], body[9], body[10], body[11], body[12]];
      channels = color === 2 ? 3 : color === 6 ? 4 : 0;
      if (depth !== 8 || channels === 0 || interlace !== 0) {
        throw new Error(`a PNG of depth ${depth}, color type ${color}, interlace ${interlace}`);
      }
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? (pixels[row + x - channels] ?? 0) : 0;
      const up = y > 0 ? (pixels[row - stride + x] ?? 0) : 0;
      const corner = y > 0 && x >= channels ? (pixels[row - stride + x - channels] ?? 0) : 0;
      let value = line[x] ?? 0;
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      }
      pixels[row + x] = value & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** The share of pixels whose color moved by more than a tenth between two PNGs of one window. */
export function pngChange(a: Buffer, b: Buffer): number {
  const [p, q] = [decodePng(a), decodePng(b)];
  if (p.width !== q.width || p.height !== q.height) return 1;
  let changed = 0;
  for (let i = 0, j = 0; i < p.pixels.length; i += p.channels, j += q.channels) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs((p.pixels[i + c] ?? 0) - (q.pixels[j + c] ?? 0)) > 25) {
        changed++;
        break;
      }
    }
  }
  return changed / (p.width * p.height);
}

/**
 * VS Code's own notification toasts must not cover a screen. Do Not Disturb is turned on once in
 * this VS Code (it hides info and warning toasts; an error toast still shows), and every grab
 * clears the notifications first, so a toast that was there in one grab is gone in the next and
 * the two do not agree until a grab without it.
 */
let doNotDisturb = false;
/** A grab that must show a toast (a scene of an approval's notification) leaves them alone. */
let toastsShown = false;
async function quietNotifications(): Promise<void> {
  if (toastsShown) return;
  if (!doNotDisturb) {
    await vscode.commands.executeCommand("notifications.toggleDoNotDisturbMode");
    doNotDisturb = true;
  }
  await vscode.commands.executeCommand("notifications.clearAll");
}

/**
 * Lets VS Code's toasts show for a scene of one (docs/extension.md section 6.7 Notifications): Do Not
 * Disturb is turned off, and no grab clears the notifications, until `hideToasts`. A toast must be
 * raised after this call: Do Not Disturb hides the ones raised while it was on.
 */
export async function showToasts(): Promise<void> {
  if (doNotDisturb) {
    await vscode.commands.executeCommand("notifications.toggleDoNotDisturbMode");
    doNotDisturb = false;
  }
  toastsShown = true;
}

/** Clears the toasts and puts Do Not Disturb back, as every other shot has it. */
export async function hideToasts(): Promise<void> {
  toastsShown = false;
  await vscode.commands.executeCommand("notifications.clearAll");
  await quietNotifications();
}

/** Saves the VS Code window as a PNG once, or fails with the reason. */
async function grabWindow(out: string): Promise<void> {
  if (process.platform === "linux") {
    const id = await x11Window();
    try {
      await exec("import", ["-window", id, out]);
    } catch (error) {
      throw new Error(`import could not save X11 window ${id}: ${message(error)}`);
    }
  } else if (process.platform === "win32") {
    await printWindow(out);
  } else {
    throw unsupported();
  }
  if (!existsSync(out)) throw new Error(`${out} was not written.`);
  const data = readFileSync(out);
  if (data.subarray(1, 4).toString() !== "PNG") throw new Error(`${out} is not a PNG.`);
  if (data.length <= 10_000) throw new Error(`${out} has ${data.length} bytes: an empty window.`);
}

/**
 * Saves the VS Code window as a PNG once the window shows what its pages painted. A webview
 * acknowledges a frame inside its own document, and the workbench shows it a little later (a tab
 * that has just opened stays empty for a moment), so the window is saved again every
 * `SETTLE_MS` until two shots in a row differ in less than `SETTLED` of their pixels (a spinner
 * or a running clock moves less). A window that does not settle within `settleMs` fails.
 */
const SETTLE_MS = 250;
const SETTLED = 0.005;
async function saveWindow(out: string, settleMs = 5000): Promise<void> {
  const next = `${out}.next.png`;
  // The time is the window's: the PrintWindow PowerShell is ready before it starts.
  if (process.platform === "win32") await windowPrinter();
  const deadline = Date.now() + settleMs;
  await quietNotifications();
  await grabWindow(out);
  for (;;) {
    await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MS));
    await quietNotifications();
    await grabWindow(next);
    const change = pngChange(readFileSync(out), readFileSync(next));
    renameSync(next, out);
    if (change < SETTLED) return;
    if (Date.now() >= deadline) {
      rmSync(out, { force: true });
      throw new Error(
        `${out}: the window did not settle in ${settleMs} ms (${(change * 100).toFixed(1)}% of its pixels changed in ${SETTLE_MS} ms).`,
      );
    }
  }
}

/** What this file uses of the API of VS Code's Git extension. */
interface GitRepository {
  rootUri: vscode.Uri;
  state: Record<"mergeChanges" | "indexChanges" | "workingTreeChanges", unknown[]> & {
    untrackedChanges?: unknown[];
  };
  status(): Promise<void>;
}

/**
 * Waits until VS Code's Source Control counts the changes git counts in the workspace: its badge
 * and `main*` follow the files a moment later, so the same scene showed 8 changes in one look and
 * 458 in the next. Fails when they still differ after `settleMs`.
 */
async function settleGit(shot: string, settleMs = 10_000): Promise<void> {
  const folder = process.env.LEMON_TEST_WORKSPACE ?? "";
  const extension = vscode.extensions.getExtension<{
    getAPI(version: 1): { repositories: GitRepository[] };
  }>("vscode.git");
  if (!folder || !extension) return;
  const exports = extension.isActive ? extension.exports : await extension.activate();
  const repository = exports
    .getAPI(1)
    .repositories.find((item) => item.rootUri.fsPath === vscode.Uri.file(folder).fsPath);
  if (!repository) return;
  const shown = () => {
    const { mergeChanges, indexChanges, workingTreeChanges, untrackedChanges } = repository.state;
    return [mergeChanges, indexChanges, workingTreeChanges, untrackedChanges ?? []].flat().length;
  };
  const changed = async () => {
    const { stdout } = await exec("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: folder,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    return stdout.split("\n").filter(Boolean).length;
  };
  const deadline = Date.now() + settleMs;
  for (let count = await changed(); shown() !== count; count = await changed()) {
    if (Date.now() >= deadline)
      assert.fail(`${shot}: Source Control shows ${shown()} changes and git has ${count}`);
    await repository.status();
    // The badge is drawn after the state, and its progress mark goes a moment later.
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
  }
}

/**
 * Waits until VS Code counts no error in the project (`⊗ 0` of the status bar): TypeScript answers a
 * moment after a file is opened or changed. The projects of the scenes have none, so one that
 * stays is a leftover of an earlier scene, and the shot fails with its words. Before that TypeScript
 * reads the project once more: on a machine whose inotify instances are used up (`EMFILE`) it does not
 * hear of a file a session has just written, and says the import of it is not found.
 */
async function settleProblems(shot: string, settleMs = 10_000): Promise<void> {
  const errors = () =>
    vscode.languages
      .getDiagnostics()
      .flatMap(([uri, list]) =>
        list
          .filter((item) => item.severity === vscode.DiagnosticSeverity.Error)
          .map((item) => `${basename(uri.path)}:${item.range.start.line + 1} ${item.message}`),
      );
  const none = async (until: number) => {
    while (errors().length > 0 && Date.now() < until)
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
  };
  const deadline = Date.now() + settleMs;
  await none(Date.now() + settleMs / 3);
  const first = errors();
  if (first.length > 0) {
    console.log(`       ${shot}: TypeScript reads the project anew after ${first.join("; ")}`);
    await readProjectAnew();
    // The new server has the open file once it names its symbols, and its errors a moment later.
    const open = vscode.window.activeTextEditor?.document.uri;
    if (open) await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", open);
    await new Promise<void>((resolve) => setTimeout(resolve, 1500));
    await none(deadline);
  }
  const left = errors();
  if (left.length > 0)
    assert.fail(`${shot}: VS Code counts ${left.length} problem(s): ${left.join("; ")}`);
}

export interface ShotOptions {
  /** The LEMON webviews this screen shows: each must be on screen. Others on screen are audited too. */
  views: readonly LemonView[];
  /** The language of the screen: every webview on screen must show it. */
  language: ShotLanguage;
}

/** <shot>.audit.json: what the audit found in each LEMON webview of the shot. */
export interface ShotRecord {
  shot: string;
  language: ShotLanguage;
  theme: vscode.ColorThemeKind;
  at: number;
  webviews: Omit<AuditAnswer, "type" | "id">[];
}

/** What a native LEMON tree provider keeps of its last root (src/tree.ts `served`). */
export type ServedTrees = Record<string, { served: TreeServed | undefined }>;

/** Every native LEMON tree the extension registers in the sidebar that its provider marks. */
export const nativeTrees = (lemon: LemonApi): ServedTrees => {
  const approvals = activeApprovalsTree();
  const changes = activeChangesView();
  assert.ok(approvals, "the APPROVALS tree is registered");
  assert.ok(changes, "the CHANGES tree is registered");
  return { sessions: lemon.sessions, approvals, changes, decisions: lemon.decisions };
};

/** The native LEMON trees on screen: they share one container, so they show when Sessions does. */
export const visibleTrees = (lemon: LemonApi): ServedTrees =>
  lemon.sessions.visible ? nativeTrees(lemon) : {};

/**
 * Why the screen is not yet the one asked for, or null when it is: a webview of the audit, or a
 * LEMON tree on screen whose last root was served in another language (VS Code asks a tree for its
 * root again after the language changes; until then its rows are in the other language).
 */
function notTheScreen(
  shot: string,
  answers: AuditAnswer[],
  trees: ServedTrees,
  language: ShotLanguage,
): string | null {
  for (const [name, tree] of Object.entries(trees)) {
    if (tree.served && tree.served.language !== language) {
      return `${shot}: the ${name} tree shows "${tree.served.language}", not ${language}`;
    }
  }
  for (const answer of answers) {
    if (answer.lang !== language) {
      return `${shot}: the ${answer.view} webview shows "${answer.lang}", not ${language}`;
    }
    if (answer.busy) return `${shot}: the ${answer.view} webview shows a loading state`;
    if (answer.texts === 0) return `${shot}: the ${answer.view} webview shows no text`;
  }
  return null;
}

/**
 * The file of the first of `documents` whose CodeLenses LEMON last made in another language, or null.
 * VS Code draws the lenses it kept of a file until it is given new ones, in a file that comes back
 * too: after the language changed it shows the old ones for a moment.
 */
export function lensesInAnother(
  language: ShotLanguage,
  documents: readonly Pick<vscode.TextDocument, "uri">[],
  served: { byUri: Map<string, LensServed> } = lensServed,
): string | null {
  for (const { uri } of documents) {
    const last = served.byUri.get(uri.toString());
    if (last && last.count > 0 && last.language !== null && last.language !== language)
      return basename(uri.path);
  }
  return null;
}

/** How long VS Code takes to draw lenses it was given, on a busy computer. */
const LENSES_DRAWN_MS = 1000;

/** The newest lenses LEMON made for a file on screen, by `lensServed.seq`. */
const newestLenses = (): number =>
  Math.max(
    0,
    ...vscode.window.visibleTextEditors.map(
      ({ document }) => lensServed.byUri.get(document.uri.toString())?.seq ?? 0,
    ),
  );

/**
 * Audits the LEMON webviews on screen, then saves the window as <name>.png in LEMON_TEST_SHOTS and
 * the audit as <name>.audit.json. A webview that is still loading, or a webview, a LEMON tree or the
 * CodeLenses of an editor still in the language they had, is audited again until `readyMs` passed (only the session and Run tabs acknowledge a frame,
 * section 5.5); then the call fails, without saving, with the reason. The audit's findings fail
 * the summary of W15, not this call.
 */
export async function capture(
  lemon: LemonApi,
  name: string,
  options: ShotOptions,
  readyMs = 10_000,
): Promise<ShotRecord> {
  const shot = name.replace(/\.png$/, "");
  assert.ok(shotsWanted(), `${shot}: a screenshot was asked for without LEMON_TEST_SHOTS`);
  mkdirSync(shotsFolder, { recursive: true });
  await settleGit(shot);
  await settleProblems(shot);
  const deadline = Date.now() + readyMs;
  const lenses = newestLenses();
  const why = (audited: AuditAnswer[]) => {
    const page = notTheScreen(shot, audited, visibleTrees(lemon), options.language);
    if (page !== null) return page;
    const file = lensesInAnother(
      options.language,
      vscode.window.visibleTextEditors.map((editor) => editor.document),
    );
    return file && `${shot}: the CodeLenses of ${file} are not ${options.language}`;
  };
  let answers = await auditWebviews(lemon, options.views, shot);
  let reason = why(answers);
  while (reason !== null && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    answers = await auditWebviews(lemon, options.views, shot);
    reason = why(answers);
  }
  if (reason !== null) assert.fail(`${reason} after ${readyMs} ms`);
  // VS Code has no event for a drawn lens: those it was given a moment ago get the time.
  if (newestLenses() !== lenses)
    await new Promise<void>((resolve) => setTimeout(resolve, LENSES_DRAWN_MS));
  await saveWindow(join(shotsFolder, `${shot}.png`));
  const record: ShotRecord = {
    shot: `${shot}.png`,
    language: options.language,
    theme: vscode.window.activeColorTheme.kind,
    at: Date.now(),
    webviews: answers.map(({ type: _type, id: _id, ...rest }) => rest),
  };
  writeFileSync(join(shotsFolder, `${shot}.audit.json`), JSON.stringify(record, null, 2) + "\n");
  const found = answers.reduce((n, a) => n + a.findings.length, 0);
  console.log(`       shot ${shot}.png: ${answers.length} webview(s), ${found} audit finding(s)`);
  return record;
}

/** A screen of section 1.4 that W15 expects in every theme and language. */
export interface Screen {
  name: string;
  /** The slice that brings the screen; until it lands the screen is listed but not checked. */
  pendingFrom?: string;
}

export interface ShotSummary {
  /** <screen>-<theme>-<language>.png or .audit.json not written in this run. */
  missing: string[];
  /** Every finding of every shot of this run, one line each. */
  findings: string[];
  /** How many shots of this run were audited. */
  shots: number;
}

/** What this run saved since `since`: the screens missing from `screens`, and every finding. */
export function summarizeShots(screens: readonly Screen[], since = runStarted): ShotSummary {
  const fresh = (file: string) => {
    const path = join(shotsFolder, file);
    return existsSync(path) && statSync(path).mtimeMs >= since;
  };
  const missing: string[] = [];
  for (const screen of screens) {
    if (screen.pendingFrom) continue;
    for (const theme of THEME_KEYS) {
      for (const language of SHOT_LANGUAGES) {
        const shot = `${screen.name}-${theme}-${language}`;
        for (const file of [`${shot}.png`, `${shot}.audit.json`]) {
          if (!fresh(file)) missing.push(file);
        }
      }
    }
  }
  const findings: string[] = [];
  const audits = existsSync(shotsFolder)
    ? readdirSync(shotsFolder)
        .filter((file) => file.endsWith(".audit.json") && fresh(file))
        .sort()
    : [];
  for (const file of audits) {
    const record = JSON.parse(readFileSync(join(shotsFolder, file), "utf8")) as ShotRecord;
    for (const webview of record.webviews) {
      for (const f of webview.findings) {
        const ratio = f.kind === "contrast" ? ` ${f.ratio} < ${f.need}` : "";
        const by = f.by ? `, by ${f.by}` : "";
        findings.push(
          `${record.shot} [${webview.view}] ${f.kind}${ratio} "${f.text}" at ${f.at}${by}`,
        );
      }
    }
  }
  return { missing, findings, shots: audits.length };
}

/**
 * Fails when one of `screens` has no shot of this VS Code run in every theme and both languages, or
 * when any shot of this run has an audit finding. The suite that saves the screens checks them last.
 */
export function assertScreenShots(screens: readonly Screen[]): void {
  const summary = summarizeShots(screens);
  const pending = screens.filter((s) => s.pendingFrom).map((s) => `${s.name} (${s.pendingFrom})`);
  console.log(
    `       ${summary.shots} shots audited in ${shotsFolder}; listed, not checked until their slice lands: ${pending.join(", ")}`,
  );
  const problems: string[] = [];
  if (summary.missing.length > 0) {
    problems.push(
      `${summary.missing.length} shot files of section 1.4 are missing:\n  ${summary.missing.join("\n  ")}`,
    );
  }
  if (summary.findings.length > 0) {
    problems.push(
      `${summary.findings.length} audit findings (<shot>.audit.json):\n  ${summary.findings.join("\n  ")}`,
    );
  }
  assert.ok(problems.length === 0, problems.join("\n"));
}
