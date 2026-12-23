// The screens of the VS Code suites as scripts/verify.mjs counts them: a screen that holds no page of
// LEMON was not audited, and the log says so with a number of its own.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { screens, summary } from "../scripts/verify/screens.mjs";

test("the log names the screens audited and those without a page of LEMON apart", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "lemon-screens-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const save = (name, webviews) =>
    writeFileSync(join(folder, `${name}.audit.json`), JSON.stringify({ shot: name, webviews }));
  save("session-live-dark", [{ view: "session", findings: [] }]);
  save("run-conflict-dark", [
    { view: "run", findings: [{ rule: "clipped", text: "Approve" }] },
    { view: "session", findings: [] },
  ]);
  save("settings-dark", []);
  save("older", [{ view: "session", findings: [{ rule: "clipped" }] }]);
  utimesSync(join(folder, "older.audit.json"), 1, 1);
  writeFileSync(join(folder, "session-live-dark.png"), "");

  const seen = screens(folder, 10_000);
  assert.equal(seen.audited, 2);
  assert.equal(seen.withoutPage, 1);
  assert.deepEqual(
    seen.findings.map((f) => [f.file, f.finding.rule]),
    [["run-conflict-dark.audit.json", "clipped"]],
  );
  const line = summary(seen, folder);
  assert.match(line, /^Screens: 2 audited, 1 finding\(s\); 1 without a page of LEMON /);
  assert.deepEqual(screens(join(folder, "missing"), 0), {
    audited: 0,
    withoutPage: 0,
    findings: [],
  });
});
