// The app and the published extension connect and disconnect in turn over the same settings folders
// (docs/desktop.md sections 2.3 to 2.5). After each step the entries of the other one are complete,
// and when both are gone nothing of either is left and what the person had is there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { hasExtension, loadExtension } from "./extension.mjs";
import { TEXTS, TOOLS, USED, place, writeUsed } from "./support.mjs";

const skip =
  !hasExtension() &&
  "the code of the published extension is in the history of the repository, which this copy does not have";
let extension;
const code = mkdtempSync(join(tmpdir(), "lemon-extension-"));
before(async () => {
  if (!skip) extension = await loadExtension(code);
});
after(() => rmSync(code, { recursive: true, force: true }));

const FOLDER = { "claude-code": ".claude", codex: ".codex", cursor: ".cursor" };

/**
 * The orders. In the first two the one that came last goes first, or the app goes last: every byte
 * comes back. In the other two bytes cannot come back, which the contract names (2.3 and 2.4): the
 * file of the one that leaves first was changed by the other since, so it takes out its own entries
 * only, and an empty container of theirs can stay; and when the app came first and leaves first,
 * the extension puts the app's skill back, whose text reads correctly without the app (5.5).
 */
const ORDERS = [
  { name: "extension, app, app off, extension off", steps: ["+ext", "+app", "-app", "-ext"] },
  { name: "app, extension, extension off, app off", steps: ["+app", "+ext", "-ext", "-app"] },
  {
    name: "extension, app, extension off, app off",
    steps: ["+ext", "+app", "-ext", "-app"],
    loose: true,
  },
  {
    name: "app, extension, app off, extension off",
    steps: ["+app", "+ext", "-app", "-ext"],
    loose: true,
    skillStays: true,
  },
];

/** The value of a JSON file with comments, without the containers that are empty. */
function meaning(bytes) {
  const plain = Buffer.from(bytes, "latin1")
    .toString("utf8")
    .replace(/^\ufeff/, "")
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? "");
  const pruned = (value) => {
    if (Array.isArray(value)) return value.map(pruned);
    if (value === null || typeof value !== "object") return value;
    const members = Object.entries(value)
      .map(([key, one]) => [key, pruned(one)])
      .filter(([, one]) => !(one && typeof one === "object" && Object.keys(one).length === 0));
    return Object.fromEntries(members);
  };
  return pruned(JSON.parse(plain));
}

const skillOf = (tool) => [FOLDER[tool], "skills", "lemon", "SKILL.md"];

/** Every file of the person is as it was; with `loose` an empty container may be left. */
function assertBack(now, then, { loose, skillStays }, tool) {
  const files = (all) => Object.keys(all).filter((path) => !path.endsWith("/"));
  const skill = skillOf(tool).join("/");
  if (!loose) return assert.deepEqual(now, then);
  if (skillStays) {
    const text = Buffer.from(now[skill], "latin1").toString("utf8");
    assert.doesNotMatch(text, /lemonade|lemon-host/);
  }
  for (const path of files(now)) {
    if (path === skill && skillStays) continue;
    if (then[path] === undefined) {
      // A file neither of the two can call its own any more, with nothing in it.
      const left = path.endsWith(".toml") ? now[path].trim() : meaning(now[path]);
      assert.ok(
        left === "" || Object.keys(left).every((key) => key === "version"),
        `${path}: ${now[path]}`,
      );
    } else if (path.endsWith(".toml")) assert.equal(now[path].trimEnd(), then[path].trimEnd());
    else assert.deepEqual(meaning(now[path]), meaning(then[path]), path);
  }
  for (const path of files(then)) assert.ok(now[path] !== undefined, `${path} is gone`);
}

for (const tool of TOOLS)
  for (const home of ["fresh", "used"])
    for (const order of ORDERS)
      test(`${tool}, ${home} home: ${order.name}`, { skip }, async (t) => {
        const s = place(t).install();
        mkdirSync(s.at(FOLDER[tool]), { recursive: true });
        if (home === "used") writeUsed(s);
        const workspace = join(s.base, "work space");
        mkdirSync(join(workspace, ".git", "info"), { recursive: true });
        const plan = {
          root: join(s.base, "data 자료", "lemon"),
          home: s.home,
          env: {},
          platform: process.platform,
          workspace,
          ceiling: s.base,
        };
        const app = s.face();
        const then = s.snapshot();
        const on = { app: false, ext: false };
        // The extension has no skill for Cursor: it writes a rule into the project.
        const shared = tool !== "cursor";
        for (const [i, step] of order.steps.entries()) {
          const [sign, who] = [step[0], step.slice(1)];
          const last = i === order.steps.length - 1;
          on[who] = sign === "+";
          if (who === "app") {
            const { failed } = await app[on.app ? "connect" : "disconnect"]([tool]);
            assert.deepEqual(failed, [], step);
          } else {
            const out = await extension[on.ext ? "connect" : "disconnect"](tool, plan);
            assert.ok(on.ext ? out.ok : !out.failed, `${step}: ${JSON.stringify(out)}`);
          }
          // Each start of the window looks after the app's entries and leaves the others alone.
          assert.deepEqual(await app.keep(), []);

          const [state] = (await app.agents()).filter(({ agent }) => agent === tool);
          assert.equal(state.connected, on.app ? "yes" : "no", step);
          const status = await extension.status(tool, plan);
          // The skill is the one file of both (2.4): the extension takes the app's for a changed one.
          const others = (status.items ?? []).filter(({ reason }) => reason !== "skill");
          if (on.ext) assert.equal(status.state, "connected", `${step}: ${JSON.stringify(status)}`);
          else
            assert.ok(
              others.every((item) => item.state === "absent"),
              JSON.stringify(others),
            );
          const there = on.app || (shared && (on.ext || (last && !!order.skillStays)));
          assert.equal(existsSync(s.at(...skillOf(tool))), there, step);
        }
        const now = s.snapshot();
        assertBack(now, then, { ...order, skillStays: shared && order.skillStays }, tool);
        for (const [path, bytes] of Object.entries(now))
          assert.doesNotMatch(bytes, /lemonade|lemon-host/, path);
        // The entries of the person are in the files that had some.
        if (home === "used")
          for (const path of Object.keys(USED)) assert.ok(now[path] !== undefined, path);
      });

test("the skill the extension can leave behind is the app's, which says what to do", () => {
  const text = readFileSync(join(TEXTS, "skill.md"), "utf8");
  assert.match(text, /not installed or not connected/);
});
