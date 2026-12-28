// What the host program loads at its start (docs/desktop.md section 17.1). The agents start it for
// every event of every conversation, and each library of Windows it names is loaded before `main`.
// Those of the window system take 4 ms of the 50 there are, and no part of the host has a window.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ONLY_WINDOWS, binary, ensureHost } from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

/** The libraries in the import table of a 64-bit program. */
function imports(file) {
  const bytes = readFileSync(file);
  const head = bytes.readUInt32LE(0x3c);
  const count = bytes.readUInt16LE(head + 6);
  const optional = head + 24;
  const sections = optional + bytes.readUInt16LE(head + 20);
  /** Where an address of the loaded program lies in the file. */
  const place = (address) => {
    for (let at = sections; at < sections + count * 40; at += 40) {
      const start = bytes.readUInt32LE(at + 12);
      const size = bytes.readUInt32LE(at + 16);
      if (address >= start && address < start + size)
        return address - start + bytes.readUInt32LE(at + 20);
    }
    throw new Error(`No section has ${address}.`);
  };
  const names = [];
  // The second entry of the data directories, whose rows have 20 bytes and end with an empty one.
  for (
    let row = place(bytes.readUInt32LE(optional + 120));
    bytes.readUInt32LE(row + 12);
    row += 20
  ) {
    const name = place(bytes.readUInt32LE(row + 12));
    names.push(bytes.toString("latin1", name, bytes.indexOf(0, name)).toLowerCase());
  }
  return names;
}

test("the host loads nothing of the window system at its start", { skip: ONLY_WINDOWS }, () => {
  const names = imports(binary);
  assert.ok(names.includes("kernel32.dll"), names.join(", "));
  const windows = /^(shell32|user32|gdi32|ole32|oleaut32|combase|shlwapi|comctl32|imm32)\.dll$/;
  assert.deepEqual(
    names.filter((name) => windows.test(name)),
    [],
  );
});
