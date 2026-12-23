#!/usr/bin/env node
// The evidence that LEMON works in the Cursor editor of this machine (docs/extension.md section 20.1
// and EX10), from the release VSIX of out/:
//
//   node tests/ext/cursor-editor.mjs [--real] [--out <folder>] [--vsix <file>] [--wait <minutes>]
//
//   --real   one short chat in Cursor's own agent edits a file and runs the tests. Without it the
//            run does everything but the chat, and no model is called.
//   --out    where B23/cursor.md, its frames and cursor-session.json go, and of a chat
//            B17/cursor-interactive.md: the tokens its hooks carried and those LEMON shows
//            (default .lemon-dev/beta/evidence)
//   --vsix   another VSIX than the one of out/
//   --wait   how long to wait when the person's Cursor is open (default 10 minutes); it is never
//            closed, and the run ends with exit 3 when it stays open
//
// It also looks for Windsurf and writes B23/windsurf.md (cursor-editor/windsurf.mjs). On Windows that
// is all it does: the window of Cursor is driven on Linux only.
//
// The sign-in lives in the person's Cursor profile, so the window uses that profile, with a
// temporary extensions folder and a temporary LEMON folder (LEMON_ROOT). The settings, and what
// Cursor brings up to date in ~/.cursor at a start, are written back byte for byte on every exit
// (cursor-editor/profile.mjs); the evidence names every change with the hashes before and after.
// While the run has the profile, a Cursor the person starts would open its window on the run's own
// display: the run takes a few minutes.
//
// The window has a display of its own (xvfb-run). Every run holds the lock of the runs that change
// the agents' settings on this machine; it takes the lock itself unless a parent (flock) has it.
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { onOwnDisplay, options, releaseVsix, repo, vsixLine } from "./install-evidence/editor.mjs";
import { lockFile, lockedByParent, waitForClosed } from "./cursor-editor/profile.mjs";
import { windsurfCheck } from "./cursor-editor/windsurf.mjs";

const args = options(process.argv.slice(2));
const out = resolve(args.value("out") ?? join(repo, ".lemon-dev", "beta", "evidence"));
const log = (line) => console.log("   " + line);
const wrote = (files) => {
  for (const file of files) console.log("   wrote " + relative(repo, join(out, file)));
};

if (process.platform !== "linux") {
  if (process.platform !== "win32") {
    console.error("tests/ext/cursor-editor.mjs runs on Linux, and on Windows for windsurf.md.");
    process.exit(2);
  }
  const windsurf = windsurfCheck({ out, log });
  wrote(windsurf.files);
  console.log("Cursor itself is driven on Linux only (xvfb-run and xdotool): no cursor.md here.");
  process.exit(windsurf.ok ? 0 : 1);
}
const lock = lockFile(repo);
if (existsSync(dirname(lock)) && !lockedByParent(lock)) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => undefined);
  console.log("Taking the lock " + relative(repo, lock));
  const child = spawn("flock", [lock, process.execPath, ...process.argv.slice(1)], {
    stdio: "inherit",
  });
  process.exit(await new Promise((done) => child.on("close", (code) => done(code ?? 1))));
}
await onOwnDisplay("LEMON_CURSOR_XVFB");

let ok = false;
try {
  const windsurf = windsurfCheck({ out, log });
  wrote(windsurf.files);
  const vsix = releaseVsix(args.value("vsix"));
  console.log("VSIX " + vsixLine(vsix).replaceAll("`", ""));
  if (!(await waitForClosed(Number(args.value("wait") ?? 10), log))) {
    console.error("The person's Cursor is still open. Nothing was started or changed.");
    process.exit(3);
  }
  const { cursorEditor } = await import("./cursor-editor/run.mjs");
  const result = await cursorEditor({ vsix, out, real: args.flag("real"), log });
  wrote(result.files);
  ok = result.ok && windsurf.ok;
} catch (error) {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
}
console.log(ok ? "Cursor evidence passed." : "Cursor evidence FAILED.");
process.exit(ok ? 0 : 1);
