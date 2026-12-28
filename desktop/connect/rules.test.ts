// Cursor's rule in a project, which LEMON's hook writes and Disconnect takes back
// (docs/desktop.md section 4.6; CN12 and CN14 of docs/extension.md).
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { holds, isWindows } from "../files.test.ts";
import { isExcluded, readNotes, removeRules, ruleState, withoutLine } from "./rules.ts";
import { Sandbox } from "./sandbox.test.ts";
import { sha256 } from "./text.ts";

const RULE = "---\nalwaysApply: true\n---\n\nthe guide\n";

/** What the hook does at the first call in a project. */
function call(sb: Sandbox, project: string, exclude: string | null, line: string) {
  const path = sb.write(join(project, ".cursor", "rules", "lemonade.mdc"), RULE);
  if (exclude) sb.write(exclude, (existsSync(exclude) ? sb.read(exclude) : "") + line + "\n");
  const note = join(sb.root, "connect", "cursor", "rules", `${sha256(path).slice(0, 16)}.json`);
  sb.write(note, JSON.stringify({ path, sha256: sha256(RULE), exclude, line }));
  return { path, note };
}

async function withSandbox(check: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

describe("the rule of a project", () => {
  it("goes with its line, its empty folders and its note, in every project", () =>
    withSandbox(async (sb) => {
      const one = join(sb.base, "프로젝트 하나");
      const two = join(sb.base, "two");
      const own = sb.write(join(one, ".cursor", "rules", "mine.mdc"), "mine");
      const exclude = sb.write(join(one, ".git", "info", "exclude"), "# mine\n*.log\n");
      const first = call(sb, one, exclude, "/.cursor/rules/lemonade.mdc");
      const second = call(sb, two, null, "/.cursor/rules/lemonade.mdc");
      const notes = await readNotes(sb.root);
      expect(notes).toHaveLength(2);
      for (const note of notes) expect(await ruleState(note)).toBe("ours");
      expect((await Promise.all(notes.map(isExcluded))).sort()).toEqual([false, true]);
      expect(await removeRules(sb.root)).toEqual([]);
      for (const { path, note } of [first, second])
        expect([existsSync(path), existsSync(note)]).toEqual([false, false]);
      expect(sb.read(exclude)).toBe("# mine\n*.log\n");
      expect(sb.read(own)).toBe("mine");
      expect(readdirSync(two)).toEqual([]);
      expect(await readNotes(sb.root)).toEqual([]);
    }));

  it("stays when somebody changed it, and is named once", () =>
    withSandbox(async (sb) => {
      const project = join(sb.base, "p");
      const exclude = join(project, ".git", "info", "exclude");
      const { path, note } = call(sb, project, exclude, "/.cursor/rules/lemonade.mdc");
      sb.write(path, RULE + "and mine\n");
      expect(await removeRules(sb.root)).toEqual([{ path, why: "changed" }]);
      expect(sb.read(path)).toBe(RULE + "and mine\n");
      // It is the person's file now, so Git shows it again.
      expect(sb.read(exclude)).toBe("");
      expect(existsSync(note)).toBe(false);
      expect(await removeRules(sb.root)).toEqual([]);
    }));

  it("is no matter when the project or the rule is gone, or the note cannot be read", () =>
    withSandbox(async (sb) => {
      const gone = call(sb, join(sb.base, "gone"), join(sb.base, "gone", "exclude"), "/x");
      rmSync(join(sb.base, "gone"), { recursive: true });
      const notes = dirname(gone.note);
      sb.write(join(notes, "half.json"), '{ "path": "/x');
      sb.write(join(notes, "relative.json"), '{ "path": "a/b", "sha256": "", "line": "" }');
      expect(await removeRules(sb.root)).toEqual([]);
      expect(existsSync(gone.note)).toBe(false);
      expect(await removeRules(join(sb.base, "no root"))).toEqual([]);
    }));

  it("keeps its note while a file cannot be changed", () =>
    withSandbox(async (sb) => {
      const project = join(sb.base, "p");
      const exclude = join(project, ".git", "info", "exclude");
      const { path, note } = call(sb, project, exclude, "/r");
      chmodSync(exclude, 0o444);
      expect(await removeRules(sb.root)).toEqual([{ path: exclude, why: "readOnly" }]);
      expect([existsSync(path), existsSync(note)]).toEqual([false, true]);
      chmodSync(exclude, 0o644);
      expect(await removeRules(sb.root)).toEqual([]);
      expect([sb.read(exclude), existsSync(note)]).toEqual(["", false]);
    }));

  it.runIf(isWindows)("is waited for while another program holds it, and never forgotten", () =>
    withSandbox(async (sb) => {
      const one = call(sb, join(sb.base, "one"), null, "");
      const two = call(sb, join(sb.base, "two"), null, "");
      await Promise.all([holds(one.path, 100), holds(two.note, 100)]);
      const letGo = await holds(two.path);
      expect(await removeRules(sb.root)).toEqual([{ path: two.path, why: "busy" }]);
      await letGo();
      expect([one, two].map(({ path, note }) => [existsSync(path), existsSync(note)])).toEqual([
        [false, false],
        [true, true],
      ]);
      expect(await removeRules(sb.root)).toEqual([]);
      expect([existsSync(two.path), existsSync(two.note)]).toEqual([false, false]);
    }),
  );

  // The notes are read in the order of their names, which say nothing of what came first.
  it.each([
    ["missing", ["0", "f"]],
    ["missing", ["f", "0"]],
    ["open", ["0", "f"]],
    ["open", ["f", "0"]],
  ] as const)("leaves the exclude file as it was: %s, notes %s", (was, names) =>
    withSandbox(async (sb) => {
      const exclude = join(sb.base, "p", ".git", "info", "exclude");
      const before = was === "open" ? "*.log\n/mine" : null;
      if (before !== null) sb.write(exclude, before);
      const lines = names.map((name, n) => {
        const line = `/${n}/lemonade.mdc`;
        const path = sb.write(join(sb.base, "p", String(n), "lemonade.mdc"), RULE);
        const note = { path, sha256: sha256(RULE), exclude, line, ...(n === 0 && { was }) };
        sb.write(join(sb.root, "connect", "cursor", "rules", `${name}.json`), JSON.stringify(note));
        return line;
      });
      const written = `${before === null ? "" : `${before}\n`}${lines.join("\n")}\n`;
      sb.write(exclude, written);
      expect(await removeRules(sb.root)).toEqual([]);
      expect(existsSync(exclude) ? sb.read(exclude) : null).toBe(before);
      // What the person wrote behind them stays, with the line before it whole.
      if (before === null) return;
      for (const [n, name] of names.entries()) {
        const path = sb.write(join(sb.base, "p", String(n), "lemonade.mdc"), RULE);
        const note = {
          path,
          sha256: sha256(RULE),
          exclude,
          line: lines[n],
          ...(n === 0 && { was }),
        };
        sb.write(join(sb.root, "connect", "cursor", "rules", `${name}.json`), JSON.stringify(note));
      }
      sb.write(exclude, `${written}/later\n`);
      expect(await removeRules(sb.root)).toEqual([]);
      expect(sb.read(exclude)).toBe(`${before}\n/later\n`);
    }),
  );

  it("takes the whole line out in every line end, and nothing like it", () => {
    const line = "/app/.cursor/rules/lemonade.mdc";
    for (const [text, left] of [
      [`${line}\n`, ""],
      [line, ""],
      [`a\r\n${line}\r\nb\r\n`, "a\r\nb\r\n"],
      [`a\n${line}\nb`, "a\nb"],
      [`${line}\n${line}\n`, ""],
      [`# ${line}\n/web${line}\n`, `# ${line}\n/web${line}\n`],
      ["", ""],
    ] as const)
      expect(withoutLine(text, line), text).toBe(left);
  });
});

describe("CN12 and CN14: what git itself says", () => {
  it("hides the rule of a folder and a worktree, and shows a clean tree after Disconnect", () =>
    withSandbox(async (sb) => {
      const top = join(sb.base, "work space");
      const git = (cwd: string, ...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
          {
            cwd,
            encoding: "utf8",
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: join(sb.base, "none"),
              GIT_CONFIG_NOSYSTEM: "1",
            },
          },
        );
      const status = (at: string) => git(at, "status", "--porcelain", "-uall").trim();
      for (const dir of ["app", "app/[slug]"]) sb.write(join(top, dir, "a.ts"), "x\n");
      git(top, "init", "--quiet", "--initial-branch=main");
      git(top, "add", ".");
      git(top, "commit", "--quiet", "-m", "First");
      const tree = join(sb.base, "wt");
      git(top, "worktree", "add", "--quiet", "-b", "wt", tree);
      const exclude = join(top, ".git", "info", "exclude");
      mkdirSync(dirname(exclude), { recursive: true });
      const before = sb.write(exclude, "# mine\n*.log\n") && sb.read(exclude);
      call(sb, top, exclude, "/.cursor/rules/lemonade.mdc");
      call(sb, join(top, "app", "[slug]"), exclude, "/app/\\[slug]/.cursor/rules/lemonade.mdc");
      call(sb, tree, exclude, "/.cursor/rules/lemonade.mdc");
      expect([status(top), status(tree)]).toEqual(["", ""]);
      expect(await removeRules(sb.root)).toEqual([]);
      expect([status(top), status(tree)]).toEqual(["", ""]);
      expect(sb.read(exclude)).toBe(before);
      for (const folder of [top, join(top, "app", "[slug]"), tree])
        expect(existsSync(join(folder, ".cursor"))).toBe(false);
    }));
});
