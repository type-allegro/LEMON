// The window of `uninstall.exe` (docs/desktop.md section 18.3) lets the person choose to remove the records
// too. The window is only looked at here: nothing is removed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setupProgram } from "../../scripts/package/windows.mjs";
import { ONLY_WINDOWS, atEnd, build, environment, removeTree, scratch } from "./support.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const LOOK = fileURLToPath(new URL("removal.ps1", import.meta.url));

test(
  "the records can be ticked in the window that removes LEMON",
  { skip: ONLY_WINDOWS },
  async (t) => {
    build("lemonade-setup");
    const base = scratch("removal");
    atEnd(t, () => removeTree(base));
    const [installed, records] = [join(base, "Programs", "lemonade"), join(base, "records")];
    for (const folder of [installed, records]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(installed, "lemonade-build.json"), "{}\n");
    const program = join(installed, "uninstall.exe");
    const built = join(REPOSITORY, "target", "debug", "lemonade-setup.exe");
    writeFileSync(program, setupProgram(built, Math.floor(Date.now() / 1000)));
    for (const [args, then] of [
      [[], "On"],
      // It was ticked at first.
      [["--with-data"], "Off"],
    ]) {
      const window = spawn(program, args, { env: environment(records), stdio: "ignore" });
      const ended = once(window, "exit");
      try {
        const look = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", LOOK];
        const said = execFileSync("powershell.exe", [...look, "-Of", String(window.pid)], {
          encoding: "utf8",
          windowsHide: true,
        });
        assert.deepEqual(JSON.parse(said), { enabled: true, then }, args.join(" "));
      } finally {
        window.kill();
        await ended;
      }
    }
  },
);
