#!/usr/bin/env node
"use strict";
// A plain shell for the evidence run's "uncertain command" frame (docs/extension.md section 4.11):
// it marks prompts and commands with VS Code's shell integration sequences (OSC 633 A, B, C, D and
// P;Cwd) but never sends the command line itself (633 E), as a shell without VS Code's script
// does, and starts each command at the left-most column. VS Code then reads the command from the
// screen with Low confidence (vscode.TerminalShellExecutionCommandLineConfidence), and LEMON records it
// with detail.uncertain. Each line is run with sh -c in the current folder.
const { spawnSync } = require("node:child_process");
const readline = require("node:readline");

const osc = (body) => process.stdout.write(`\u001b]633;${body}\u0007`);
function prompt() {
  osc(`P;Cwd=${process.cwd()}`);
  // The prompt text stands on its own line, so the command starts at the left-most column: with no
  // command line of its own (633 E), VS Code reads it from the screen with Low confidence.
  process.stdout.write("plain$\r\n");
  osc("A");
  osc("B");
}

const input = readline.createInterface({ input: process.stdin, terminal: false });
prompt();
input.on("line", (line) => {
  const command = line.trim();
  if (command === "exit") process.exit(0);
  if (!command) {
    prompt();
    return;
  }
  osc("C");
  const run = spawnSync("sh", ["-c", command], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  process.stdout.write(
    String(run.stdout ?? "").replace(/\n/g, "\r\n") +
      String(run.stderr ?? "").replace(/\n/g, "\r\n"),
  );
  osc(`D;${run.status ?? 1}`);
  prompt();
});
input.on("close", () => process.exit(0));
