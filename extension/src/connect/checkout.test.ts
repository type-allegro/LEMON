// CN17: one settings file for a checkout, the one Claude Code reads (docs/extension.md section 4.2).
// The places are those measured with Claude Code 2.1.355, whose hooks wrote a marker each.
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudePlaces } from "./checkout";
import { claudeSettingsSpec, isLemonHook } from "./hooks";
import { claudeHooks, connectTool, disconnectTool, statusOfTool } from "./run";
import { Sandbox } from "./sandbox.test";
import { connectFiles, recordPath } from "./restore";

const posix = process.platform !== "win32";
const settings = (folder: string) => join(folder, ".claude", "settings.local.json");

/** A repository with folders and linked worktrees, one of a bare repository, and a submodule. */
function checkouts(sb: Sandbox) {
  const folder = (...names: string[]) => {
    const path = join(sb.base, ...names);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const head = (git: string) => sb.write(join(git, "HEAD"), "ref: refs/heads/main\n");
  const repo = folder("repo");
  head(join(repo, ".git"));
  const web = folder("repo", "web");
  const worktree = (name: string, git: string) => {
    const wt = folder(name);
    folder(name, "web");
    const own = join(git, "worktrees", name);
    sb.write(join(own, "commondir"), "../..\n");
    sb.write(join(wt, ".git"), `gitdir: ${own}\n`);
    return wt;
  };
  const wt = worktree("wt", join(repo, ".git"));
  const bare = folder("bare.git");
  head(bare);
  const tree = worktree("tree", bare);
  const sub = folder("repo", "sub");
  head(join(repo, ".git", "modules", "sub"));
  sb.write(join(sub, ".git"), "gitdir: ../.git/modules/sub\n");
  folder("repo", "sub", "web");
  const empty = folder("empty");
  folder("empty", ".git");
  folder("empty", "web");
  const plain = folder("plain");
  folder("plain", "web");
  return { repo, web, wt, bare, tree, sub, empty, plain };
}

async function sandbox(check: (sb: Sandbox) => Promise<void> | void): Promise<void> {
  const sb = new Sandbox();
  try {
    await check(sb);
  } finally {
    sb.dispose();
  }
}

const hooksIn = (sb: Sandbox, file: string): number => {
  if (!existsSync(file)) return 0;
  const { hooks } = JSON.parse(sb.read(file)) as {
    hooks?: Record<string, { hooks: unknown[] }[]>;
  };
  return Object.values(hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks)
    .filter(isLemonHook).length;
};

describe.runIf(posix)("CN17: the places Claude Code reads", () => {
  it("are the top of the checkout, of the main one for a worktree, or the folder itself", () =>
    sandbox((sb) => {
      const at = checkouts(sb);
      const { repo, web, wt, bare, tree, sub, empty, plain } = at;
      const cases: [folder: string, settings: string, project: string][] = [
        [repo, repo, repo],
        [web, repo, repo],
        [wt, repo, repo],
        [join(wt, "web"), repo, repo],
        [sub, sub, sub],
        [join(sub, "web"), sub, sub],
        // An empty .git is a checkout to Claude Code, though not to git.
        [join(empty, "web"), empty, empty],
        [tree, tree, bare],
        [join(tree, "web"), join(tree, "web"), bare],
        [plain, plain, plain],
        [join(plain, "web"), join(plain, "web"), join(plain, "web")],
      ];
      for (const [folder, local, project] of cases)
        expect(claudePlaces(folder, sb.plan()), folder).toEqual({
          settings: local,
          project: realpathSync(project),
        });
      // A home folder that is a repository keeps the settings with the folder.
      expect(claudePlaces(web, sb.plan({ home: repo }))).toEqual({
        settings: web,
        project: realpathSync(repo),
      });
      // On Windows the settings stay in the folder a session starts in.
      expect(claudePlaces(web, sb.plan({ platform: "win32" })).settings).toBe(web);
      expect(claudePlaces(join(sb.base, "gone"), sb.plan()).settings).toBe(join(sb.base, "gone"));
    }));

  it("have one name for a repository opened through a link", () =>
    sandbox((sb) => {
      const { repo, web } = checkouts(sb);
      const link = join(sb.base, "link");
      symlinkSync(repo, link);
      const real = realpathSync(repo);
      for (const folder of [link, join(link, "web")])
        expect(claudePlaces(folder, sb.plan())).toEqual({ settings: link, project: real });
      // A link to a folder inside is in the checkout it leads to.
      symlinkSync(web, join(sb.base, "link-web"));
      expect(claudePlaces(join(sb.base, "link-web"), sb.plan())).toEqual({
        settings: real,
        project: real,
      });
    }));
});

describe.runIf(posix)("CN17: a window on a folder inside a checkout", () => {
  it("shows the Connect of the top, and writes no second file", () =>
    sandbox(async (sb) => {
      const { repo, web, wt } = checkouts(sb);
      const plan = (workspace: string) => sb.plan({ workspace });
      expect(await claudeHooks(plan(web), web)).toBe("none");
      expect((await connectTool("claude-code", plan(repo))).ok).toBe(true);
      for (const folder of [repo, web, wt, join(wt, "web")]) {
        expect(await claudeHooks(plan(folder), folder), folder).toBe("connected");
        expect(await statusOfTool("claude-code", plan(folder)), folder).toEqual({
          state: "connected",
        });
        expect(await connectTool("claude-code", plan(folder))).toEqual({ ok: true, changed: [] });
        expect(existsSync(settings(folder))).toBe(folder === repo);
      }
      const projects = JSON.parse(sb.read(join(sb.home, ".claude.json"))).projects;
      expect(Object.keys(projects)).toEqual([realpathSync(repo)]);
      // Disconnect in any of them takes the one file back.
      const out = await disconnectTool("claude-code", plan(web));
      expect([out.failed, out.notes]).toEqual([undefined, []]);
      expect(existsSync(join(repo, ".claude"))).toBe(false);
      expect(await claudeHooks(plan(repo), repo)).toBe("none");
      expect(existsSync(join(sb.home, ".claude.json"))).toBe(false);
    }));

  it("connects the whole checkout, and another project keeps its own", () =>
    sandbox(async (sb) => {
      const { repo, web, sub, plain } = checkouts(sb);
      await connectTool("claude-code", sb.plan({ workspace: web }));
      expect(hooksIn(sb, settings(repo))).toBe(7);
      expect(existsSync(settings(web))).toBe(false);
      for (const other of [sub, plain]) {
        expect(await claudeHooks(sb.plan(), other)).toBe("none");
        await connectTool("claude-code", sb.plan({ workspace: other }));
        expect(hooksIn(sb, settings(other))).toBe(7);
      }
      const skill = join(sb.home, ".claude", "skills", "lemon", "SKILL.md");
      await disconnectTool("claude-code", sb.plan({ workspace: repo }));
      expect([hooksIn(sb, settings(repo)), hooksIn(sb, settings(sub))]).toEqual([0, 7]);
      expect(existsSync(skill)).toBe(true);
      await disconnectTool("claude-code", sb.plan({ workspace: sub }));
      await disconnectTool("claude-code", sb.plan({ workspace: plain }));
      expect(existsSync(skill)).toBe(false);
    }));

  /** What an earlier LEMON did in a window on `folder`: the file and the project entry there. */
  const earlier = async (sb: Sandbox, folder: string) => {
    const spec = claudeSettingsSpec(settings(folder), sb.root, process.platform);
    await connectFiles({ root: sb.root, tool: "claude-code" }, [spec]);
    const file = join(sb.home, ".claude.json");
    const state = existsSync(file) ? JSON.parse(sb.read(file)) : { projects: {} };
    state.projects[folder] = {
      mcpServers: { lemon: { command: `${sb.root}/bin/lemon-host`, args: ["mcp"] } },
    };
    sb.write(file, JSON.stringify(state));
  };

  it("moves what an earlier LEMON wrote in the folder to the file of the checkout", () =>
    sandbox(async (sb) => {
      const { repo, web } = checkouts(sb);
      const other = join(repo, "app");
      mkdirSync(other);
      const mine = '{\n  "env": { "A": "1" }\n}\n';
      sb.write(settings(other), mine);
      await earlier(sb, web);
      await earlier(sb, other);
      // A session there has the hooks, so it is connected; its server is not where one is looked for.
      expect(await claudeHooks(sb.plan(), web)).toBe("connected");
      expect(await claudeHooks(sb.plan(), repo)).toBe("none");
      expect(await statusOfTool("claude-code", sb.plan({ workspace: web }))).toMatchObject({
        state: "needs-attention",
        reasonKey: "mcp",
      });
      const out = await connectTool("claude-code", sb.plan({ workspace: web }));
      expect(out.ok && out.kept).toBeUndefined();
      expect(hooksIn(sb, settings(repo))).toBe(7);
      expect(existsSync(join(web, ".claude"))).toBe(false);
      expect(sb.read(settings(other))).toBe(mine);
      const projects = JSON.parse(sb.read(join(sb.home, ".claude.json"))).projects;
      expect(Object.keys(projects)).toEqual([realpathSync(repo)]);
      expect(await statusOfTool("claude-code", sb.plan({ workspace: web }))).toEqual({
        state: "connected",
      });
      await disconnectTool("claude-code", sb.plan({ workspace: repo }));
      expect([repo, web, other].map((folder) => hooksIn(sb, settings(folder)))).toEqual([0, 0, 0]);
      expect(sb.read(join(sb.home, ".claude.json"))).not.toContain("lemon");
    }));

  it("Disconnect takes the files of an earlier LEMON in every folder back too", () =>
    sandbox(async (sb) => {
      const { repo, web, wt } = checkouts(sb);
      for (const folder of [web, wt]) await earlier(sb, folder);
      await disconnectTool("claude-code", sb.plan({ workspace: repo }));
      for (const folder of [web, wt]) {
        expect(existsSync(join(folder, ".claude")), folder).toBe(false);
        expect(
          existsSync(recordPath({ root: sb.root, tool: "claude-code" }, settings(folder))),
        ).toBe(false);
      }
      expect(sb.read(join(sb.home, ".claude.json"))).not.toContain("lemon");
    }));

  it("names an earlier file that it could not change", () =>
    sandbox(async (sb) => {
      const { repo, web } = checkouts(sb);
      await earlier(sb, web);
      // A folder of that name took the place of the file: nothing can be read there.
      const text = sb.read(settings(web));
      rmSync(settings(web));
      symlinkSync(join(sb.base, "gone"), settings(web));
      const out = await connectTool("claude-code", sb.plan({ workspace: web }));
      expect(out).toMatchObject({ ok: true, kept: settings(web) });
      expect(hooksIn(sb, settings(repo))).toBe(7);
      expect(text).toContain("lemon-host");
    }));

  it("counts hooks in the files Connect never writes, and files that cannot be read", () =>
    sandbox(async (sb) => {
      const { repo, web } = checkouts(sb);
      const plan = sb.plan({ workspace: web });
      await connectTool("claude-code", plan);
      const text = sb.read(settings(repo));
      rmSync(settings(repo));
      expect(await claudeHooks(plan, web)).toBe("none");
      for (const file of [
        join(web, ".claude", "settings.json"),
        join(sb.home, ".claude", "settings.json"),
      ]) {
        sb.write(file, text);
        expect(await claudeHooks(plan, web), file).toBe("connected");
        expect((await statusOfTool("claude-code", plan)).state, file).toBe("connected");
        rmSync(file);
      }
      // The shared file of the top is not read by a session that starts in web.
      sb.write(join(repo, ".claude", "settings.json"), text);
      expect(await claudeHooks(plan, web)).toBe("none");
      expect(await claudeHooks(sb.plan(), repo)).toBe("connected");
      sb.write(settings(repo), "{ broken");
      expect(await claudeHooks(plan, web)).toBe("invalid");
    }));
});
