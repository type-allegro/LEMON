// The process list of scripts/measure-ext/processes.mjs, which finds and kills only the processes
// a measurement started (N5 kills a VS Code window with it). Synthetic lines, then this machine's
// own list, which must hold this process.
import "../../scripts/measure-ext/prelude.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { listProcesses, parse, withNeedle } from "../../scripts/measure-ext/processes.mjs";

const CODE = String.raw`C:\Program Files\Code\Code.exe`;
const USER_DATA = String.raw`C:\t\ud`;
const EXPECTED = [
  { pid: 4, ppid: 0, command: "" },
  { pid: 7012, ppid: 640, command: `${CODE} --user-data-dir=${USER_DATA}` },
  { pid: 7020, ppid: 7012, command: `${CODE} --type=renderer` },
];

test("a PowerShell list with CRLF line ends and a ps list with LF give the same processes", () => {
  const lines = EXPECTED.map((p) => `${p.pid} ${p.ppid} ${p.command}`);
  assert.deepEqual(parse(lines.join("\r\n") + "\r\n"), EXPECTED);
  assert.deepEqual(parse(lines.join("\n") + "\n"), EXPECTED);
  // The needle finds the window by its folder.
  assert.deepEqual(
    withNeedle(USER_DATA, parse(lines.join("\r\n"))).map((p) => p.pid),
    [7012],
  );
});

test("this machine's process list holds this process with its command line", () => {
  const list = listProcesses();
  const self = list.find((p) => p.pid === process.pid);
  assert.ok(self, `this process (${process.pid}) is among the ${list.length} listed`);
  assert.match(self.command, /node/i);
  assert.ok(
    list.every((p) => !p.command.endsWith("\r")),
    "no command line ends with CR",
  );
});
