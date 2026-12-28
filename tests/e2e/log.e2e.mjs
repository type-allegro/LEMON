// The logs of the window's program and of its host (docs/desktop.md section 16.4), with the real
// program and the real host.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { dispose, hostIs, launch, makeBox, waitFor } from "./app.mjs";

/** The sentences of a log. Fails for a line that does not begin with a time. */
function said(box, name) {
  let text = "";
  try {
    text = readFileSync(join(box.root, "logs", name), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => {
      const [, sentence] = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ (.+)$/.exec(line) ?? assert.fail(line);
      return sentence;
    });
}

test("the window's program says in its log what went wrong, and goes on", async () => {
  const box = makeBox();
  try {
    writeFileSync(join(box.root, "app", "settings.json"), '{"setup": the secret}');
    const { app, page } = await launch(box, { ready: false });
    await hostIs(page, "ready");
    const lines = () => said(box, "window.log");
    const has = (pattern) => waitFor(() => lines().some((line) => pattern.test(line)), pattern);
    await has(/^The settings could not be read: /);

    await app.evaluate(() => void Promise.reject(new RangeError("too far")));
    await has(/^Something in the window's program failed: RangeError: too far/);

    await app.evaluate(({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      webContents.debugger.attach();
      void webContents.debugger.sendCommand("Page.crash").catch(() => undefined);
    });
    await has(/^The page is gone \((crashed|killed)\)\. It is loaded again in \d+ ms\.$/);
    assert.doesNotMatch(lines().join("\n"), /secret/);
  } finally {
    await dispose(box);
  }
});

test("a host that does not start says why in host.log, and the window in its own", async () => {
  const box = makeBox();
  try {
    // A file has the place of the folder the host keeps its keys in.
    writeFileSync(join(box.root, "store"), "no folder");
    const { page } = await launch(box, { ready: false });
    await waitFor(() => said(box, "host.log").length, "the host to say it", 30_000);
    await hostIs(page, "failed");
    const [why] = said(box, "window.log").filter((line) => /^The host does not start: /.test(line));
    assert.ok(why, said(box, "window.log").join("\n"));
  } finally {
    await dispose(box);
  }
});

test("a crash of the window's program stands in its log with its place", async () => {
  const box = makeBox();
  try {
    const { app } = await launch(box);
    const gone = new Promise((done) => app.process().once("exit", done));
    // Electron shows an uncaught error in a dialog, which nobody would close here.
    await app.evaluate(({ dialog, app: electron }) => {
      dialog.showErrorBox = () => electron.exit(1);
      setTimeout(() => {
        throw new TypeError("no such thing");
      }, 10);
    });
    await gone;
    const crashed = /^The window's program crashed: TypeError: no such thing, at /;
    assert.ok(said(box, "window.log").some((line) => crashed.test(line)));
  } finally {
    await dispose(box);
  }
});
