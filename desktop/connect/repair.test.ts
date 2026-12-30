// On the real disk, in folders of the test: what repairs a settings file that could not be written, and
// the repairs (docs/inside.md section 10, `Repairs (37)`).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Tool } from "../../shared/journal.ts";
import { setLanguage, t, tc } from "../../ui/l10n/index.ts";
import { holds, isWindows } from "../files.test.ts";
import { HostError } from "../host/client.ts";
import { sayRefusalsWith } from "../host/refusal.ts";
import { createConnect, type Failed } from "./index.ts";
import { MOST, SENTENCES, makeWritable, repairOf, type Rights } from "./repair.ts";
import { Sandbox, TEXTS_FOLDER } from "./sandbox.test.ts";
import { shown } from "./state.ts";
import { sha256 } from "./text.ts";

/** A read-only file stops nobody who is root, and Windows has no modes. */
const isPerson = !isWindows && process.getuid?.() !== 0;

let sb: Sandbox;
/** ~/.cursor/hooks.json and ~/.cursor/mcp.json. */
let hooks: string;
let mcp: string;

beforeEach(() => {
  sb = new Sandbox();
  hooks = sb.file("cursor", "hooks.json");
  mcp = sb.file("cursor", "mcp.json");
  mkdirSync(dirname(mcp), { recursive: true });
  mkdirSync(join(sb.home, ".claude"));
  mkdirSync(join(sb.home, ".codex"));
});
afterEach(() => {
  setLanguage("en");
  sayRefusalsWith(null);
  if (existsSync(dirname(mcp))) chmodSync(dirname(mcp), 0o755);
  for (const file of [hooks, mcp]) if (existsSync(file)) chmodSync(file, 0o644);
  sb.dispose();
});

/** Connect over the home of the test. No agent is installed, so nothing is started. */
const face = () =>
  createConnect({
    root: sb.root,
    texts: TEXTS_FOLDER,
    home: sb.home,
    env: { PATH: join(sb.base, "programs") },
    proc: null,
    usual: [],
  });
const named = (path: string) => shown(path, sb.home);
/** The reason of a failure with its code, by which the window says it again in another language. */
const said = (why: "unreadable" | "readOnly" | "folder") => ({
  reason: t(`connect.problem.${why}`),
  ...{ code: `connect.problem.${why}`, args: { code: "" } },
});
const connect = async (tool: Tool): Promise<Failed> => (await face().connect([tool])).failed;

/** The refusal of an action, as the page gets it. */
async function refused(work: Promise<unknown>) {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof HostError)) throw new Error(`No refusal: ${String(error)}`);
  return { kind: error.kind, code: error.code, message: error.message };
}

describe("what repairs a failure", () => {
  it("is nothing where nothing failed", async () => {
    expect(await connect("cursor")).toEqual([]);
  });

  it.each([
    ["a comma is missing", '{\n  "a": 1\n  "b": 2\n}\n', 3],
    ["the end is missing", '{\r\n  "a": {\r\n    "b": 1\r\n', 4],
    ["a text has no end", '{\n  "a": 1,\n  "b": "x\n}\n', 3],
    ["something stands behind it", "{}\n\n{}\n", 3],
    ["a value is no value", '{ "a": yes }', 1],
  ])(
    "is to open a JSON file at the line where the reader stopped: %s",
    async (_what, text, line) => {
      sb.write(mcp, text);
      expect(await connect("cursor")).toEqual([
        { agent: "cursor", path: named(mcp), ...said("unreadable"), repair: "open", line },
      ]);
      expect(sb.read(mcp)).toBe(text);
    },
  );

  it.each([
    ["a value is missing", 'a = 1\nb =\nc = "x"\n', 2],
    ["a key stands twice", "[t]\na = 1\n\na = 2\nb = 3\n", 4],
    ["a table stands twice", "[t]\na = 1\n\n[t]\nb = 3\n", 4],
    ["a key is a value already", "a = 1\na.b = 2\nc = 3\n", 2],
    ["a text has no end", 'x = 1\ny = "z\nw = 1\n', 2],
  ])("is the same for a TOML file: %s", async (_what, text, line) => {
    const file = sb.write(join(sb.home, ".codex", "config.toml"), text);
    const failed = await connect("codex");
    expect(failed).toMatchObject([{ path: named(file), repair: "open", line }]);
    expect(sb.read(file)).toBe(text);
  });

  it.each(['{ "mcpServers": [] }', "[]"])(
    "has no line when the format is right: %s",
    async (text) => {
      sb.write(mcp, text);
      const [failed, ...others] = await connect("cursor");
      expect(others).toEqual([]);
      expect(failed).toMatchObject({ path: named(mcp), repair: "open" });
      expect(failed).not.toHaveProperty("line");
    },
  );

  it("is nothing for a file that the view cannot show as a text", async () => {
    sb.write(mcp, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
    sb.write(hooks, "{ broken\n" + " ".repeat(MOST));
    const failed = await connect("cursor");
    expect(failed.map(({ path }) => path)).toEqual([named(hooks), named(mcp)]);
    for (const one of failed) expect(one).not.toHaveProperty("repair");
  });

  it("is nothing for a folder in the place of the file", async () => {
    mkdirSync(mcp);
    const failed = await connect("cursor");
    expect(failed).toEqual([{ agent: "cursor", path: named(mcp), ...said("unreadable") }]);
  });

  it("is to make a read-only file of the person writable", async () => {
    chmodSync(sb.write(mcp, "{}"), 0o444);
    expect(await connect("cursor")).toEqual([
      { agent: "cursor", path: named(mcp), ...said("readOnly"), repair: "writable" },
    ]);
  });

  it.runIf(isPerson)("is the same for a read-only folder of the person", async () => {
    sb.write(mcp, "{}");
    chmodSync(dirname(mcp), 0o555);
    const failed = await connect("cursor");
    expect(failed).toContainEqual({
      ...{ agent: "cursor", path: named(mcp) },
      ...{ ...said("folder"), repair: "writable" },
    });
  });

  it.runIf(isWindows)("is to try again when another program holds the file", async () => {
    sb.write(mcp, "{}");
    const letGo = await holds(mcp);
    try {
      expect(await connect("cursor")).toMatchObject([{ path: named(mcp), repair: "again" }]);
    } finally {
      await letGo();
    }
    expect(await connect("cursor")).toEqual([]);
  });

  it("is to try again when the file did not hold still, or can be read by now", async () => {
    const spec = sb.files("cursor").find(({ path }) => path === mcp)!;
    sb.write(mcp, "{}");
    const rights = { platform: process.platform, uid: null };
    for (const why of ["busy", "unreadable"] as const)
      expect(await repairOf(spec, { path: mcp, why }, rights)).toEqual({ repair: "again" });
  });

  it.each([
    ["win32", "EBUSY", { repair: "again" }],
    ["win32", "EPERM", { repair: "again" }],
    ["win32", "ENOSPC", null],
    ["linux", "EACCES", null],
    ["darwin", "ENOSPC", null],
  ] as const)("on %s after %s is %j", async (platform, code, repair) => {
    const spec = sb.files("cursor").find(({ path }) => path === mcp)!;
    const refusal = { path: mcp, why: "notWritten", code } as const;
    expect(await repairOf(spec, refusal, { platform, uid: 1 })).toEqual(repair);
  });

  it("is said by Connect alone: a Disconnect that failed is no reason to connect", async () => {
    await face().connect(["cursor"]);
    chmodSync(mcp, 0o444);
    const { failed } = await face().disconnect(["cursor"]);
    expect(failed).toEqual([{ agent: "cursor", path: named(mcp), ...said("readOnly") }]);
  });
});

describe("Make it writable", () => {
  const spec = () => sb.files("cursor").find(({ path }) => path === mcp)!;
  /** The rights on `platform` for the owner of the files of this test, and what was asked of it. */
  function rights(platform: NodeJS.Platform, more: Partial<Rights> = {}) {
    const calls: [path: string, mode: string][] = [];
    const chmod = async (path: string, mode: number) =>
      void calls.push([path, (mode & 0o7777).toString(8)]);
    const uid = platform === "win32" ? null : statSync(mcp).uid;
    return { calls, rights: { platform, uid, chmod, ...more } satisfies Rights };
  }

  it.each(["linux", "darwin"] as const)(
    "gives the owner alone the right to write that file on %s",
    async (platform) => {
      chmodSync(sb.write(mcp, "{}"), 0o444);
      const { calls, rights: own } = rights(platform);
      await makeWritable(spec(), own);
      expect(calls).toEqual([[mcp, "644"]]);
    },
  );

  it("takes the read-only mark from that file on Windows", async () => {
    chmodSync(sb.write(mcp, "{}"), 0o444);
    const { calls, rights: own } = rights("win32");
    await makeWritable(spec(), own);
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe(mcp);
    // Node takes the mark away for a mode with the owner's right to write.
    expect(Number.parseInt(calls[0]![1], 8) & 0o200).toBe(0o200);
  });

  it("looks at the owner again: a file of somebody else is neither offered nor changed", async () => {
    chmodSync(sb.write(mcp, "{}"), 0o444);
    const { calls, rights: other } = rights("linux", { uid: statSync(mcp).uid + 1 });
    expect(await repairOf(spec(), { path: mcp, why: "readOnly" }, other)).toBeNull();
    expect(await refused(makeWritable(spec(), other))).toMatchObject({
      kind: "unsupported",
      code: "agentFile.refused.notYours",
    });
    expect(calls).toEqual([]);
  });

  it("changes nothing when the file can be written by now, or is gone", async () => {
    sb.write(mcp, "{}");
    const { calls, rights: own } = rights(process.platform);
    await makeWritable(spec(), own);
    rmSync(mcp);
    await makeWritable(spec(), own);
    expect(calls).toEqual([]);
  });

  it("says what the system answered when it does not give the right", async () => {
    chmodSync(sb.write(mcp, "{}"), 0o444);
    const no = async () => {
      throw Object.assign(new Error("no"), { code: "EROFS" });
    };
    const { rights: own } = rights("linux", { chmod: no });
    const { code, message } = await refused(makeWritable(spec(), own));
    expect(code).toBe("agentFile.refused.right");
    expect(message).toContain("EROFS");
  });

  it("does it on this system, and the agent can be connected then", async () => {
    chmodSync(sb.write(mcp, "{}"), 0o444);
    chmodSync(sb.write(hooks, '{ "version": 1 }'), 0o444);
    const agents = face();
    expect((await agents.connect(["cursor"])).failed).toHaveLength(2);
    await agents.writable("cursor", named(mcp));
    // Nothing wider: the file beside it stays as it is.
    expect([statSync(mcp).mode & 0o200, statSync(hooks).mode & 0o200]).toEqual([0o200, 0]);
    const { failed } = await agents.connect(["cursor"]);
    expect(failed.map(({ path }) => path)).toEqual([named(hooks)]);
    expect(sb.read(mcp)).toContain("lemonade");
  });

  it.runIf(isPerson)(
    "gives the right for the folder when that is what keeps the file",
    async () => {
      sb.write(mcp, "{}");
      chmodSync(mcp, 0o600);
      chmodSync(dirname(mcp), 0o555);
      const agents = face();
      await agents.writable("cursor", named(mcp));
      expect(statSync(dirname(mcp)).mode & 0o777).toBe(0o755);
      expect(statSync(mcp).mode & 0o777).toBe(0o600);
      expect((await agents.connect(["cursor"])).failed).toEqual([]);
    },
  );

  it.runIf(isPerson)("changes the file a link leads to", async () => {
    const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), "{}");
    chmodSync(target, 0o444);
    symlinkSync(target, mcp);
    await face().writable("cursor", named(mcp));
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });
});

describe("a path of the page", () => {
  it("is only one of the files that are found for the agent at that moment", async () => {
    const secret = sb.write(join(sb.home, ".ssh", "id"), "a secret");
    sb.write(mcp, "{}");
    const agents = face();
    for (const [tool, path] of [
      ["cursor", named(secret)],
      ["cursor", secret],
      ["cursor", `${dirname(named(mcp))}/../.ssh/id`],
      // The file is one of another agent.
      ["codex", named(mcp)],
      ["claude-code", named(mcp)],
      ["cursor", dirname(named(mcp))],
      ["cursor", ""],
    ] as const) {
      const unknown = { kind: "not_found", code: "agentFile.refused.unknown" };
      expect(await refused(agents.read(tool, path)), path).toMatchObject(unknown);
      expect(await refused(agents.writable(tool, path)), path).toMatchObject(unknown);
      const save = agents.save(tool, path, "{}", sha256("a secret"));
      expect(await refused(save), path).toMatchObject(unknown);
    }
    expect(sb.read(secret)).toBe("a secret");
    // The settings folder is gone by now, and with it the file.
    expect((await agents.read("cursor", named(mcp))).text).toBe("{}");
    renameSync(dirname(mcp), join(sb.home, "away"));
    expect((await refused(agents.read("cursor", named(mcp)))).kind).toBe("not_found");
  });
});

describe("Open it", () => {
  it("reads the text with a hash of the file", async () => {
    const text = '\ufeff{\r\n  "이름": 1\r\n  "b": 2\r\n}';
    sb.write(mcp, text);
    expect(await face().read("cursor", named(mcp))).toEqual({
      text,
      hash: sha256(readFileSync(mcp)),
    });
  });

  it("says why there is nothing to show", async () => {
    const agents = face();
    const codeAt = async () => (await refused(agents.read("cursor", named(mcp)))).code;
    expect(await codeAt()).toBe("agentFile.refused.gone");
    sb.write(mcp, " ".repeat(MOST + 1));
    expect(await codeAt()).toBe("agentFile.refused.large");
    sb.write(mcp, Buffer.from([0x7b, 0xff, 0x7d]));
    expect(await codeAt()).toBe("agentFile.refused.noText");
    sb.write(mcp, "{\0}");
    expect(await codeAt()).toBe("agentFile.refused.noText");
    rmSync(mcp);
    mkdirSync(mcp);
    expect(await codeAt()).toBe("connect.problem.unreadable");
  });

  it("saves what was typed, by a temporary name and a rename, and nothing beside it", async () => {
    sb.write(mcp, '{ "a": 1 "b": 2 }');
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    const before = statSync(mcp).ino;
    const text = '{ "a": 1, "이름": 2 }';
    const { hash } = await agents.save("cursor", named(mcp), text, was);
    expect(sb.read(mcp)).toBe(text);
    expect(hash).toBe(sha256(readFileSync(mcp)));
    expect(statSync(mcp).ino).not.toBe(before);
    expect(readdirSync(dirname(mcp))).toEqual(["mcp.json"]);
    expect(await agents.read("cursor", named(mcp))).toEqual({ text, hash });
    expect((await agents.connect(["cursor"])).failed).toEqual([]);
    // What the person saved is theirs: Disconnect gives it back.
    await agents.disconnect(["cursor"]);
    expect(sb.read(mcp)).toBe(text);
  });

  it("refuses a file that changed since it was read, and shows it when it is read again", async () => {
    sb.write(mcp, "{ broken");
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    sb.write(mcp, "{ somebody else");
    const save = () => refused(agents.save("cursor", named(mcp), "{}", was));
    expect(await save()).toMatchObject({ kind: "stale", code: "agentFile.refused.changed" });
    expect(sb.read(mcp)).toBe("{ somebody else");
    expect((await agents.read("cursor", named(mcp))).text).toBe("{ somebody else");
    rmSync(mcp);
    expect((await save()).kind).toBe("stale");
    expect(existsSync(mcp)).toBe(false);
  });

  it("writes texts up to 1 MB", async () => {
    sb.write(mcp, "{ broken");
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    // Counted in bytes: each of these letters has three.
    const long = "가".repeat(Math.ceil(MOST / 3) + 1);
    const refusal = await refused(agents.save("cursor", named(mcp), long, was));
    expect(refusal).toMatchObject({ kind: "invalid", code: "agentFile.refused.large" });
    expect(sb.read(mcp)).toBe("{ broken");
    const most = "{}".padEnd(MOST, " ");
    await agents.save("cursor", named(mcp), most, was);
    expect(statSync(mcp).size).toBe(MOST);
  });

  it("does not write a file that is read-only", async () => {
    chmodSync(sb.write(mcp, "{ broken"), 0o444);
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    const { code } = await refused(agents.save("cursor", named(mcp), "{}", was));
    expect(code).toBe("connect.problem.readOnly");
    expect(sb.read(mcp)).toBe("{ broken");
  });

  it.runIf(!isWindows)("keeps a link, and the mode of the file", async () => {
    const target = sb.write(join(sb.base, "dotfiles", "mcp.json"), "{ broken");
    chmodSync(target, 0o600);
    symlinkSync(target, mcp);
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    await agents.save("cursor", named(mcp), "{}", was);
    expect(sb.read(target)).toBe("{}");
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("waits for a Connect that is on its way", async () => {
    writeFileSync(mcp, "{}");
    const agents = face();
    const { hash: was } = await agents.read("cursor", named(mcp));
    const connecting = agents.connect(["cursor"]);
    const save = refused(agents.save("cursor", named(mcp), "{ mine", was));
    expect((await connecting).failed).toEqual([]);
    expect((await save).kind).toBe("stale");
    expect(sb.read(mcp)).toContain("lemonade");
  });
});

describe("the sentences of a refusal", () => {
  it("are those of the window, in both languages", async () => {
    for (const coded of SENTENCES) expect(tc(coded)).toBe(coded.text);
    sayRefusalsWith(tc);
    setLanguage("ko");
    const { message } = await refused(face().read("cursor", "~/x"));
    expect(message).toMatch(/[가-힣]/);
    expect(SENTENCES.map(tc).every((text) => /[가-힣]/.test(text))).toBe(true);
  });
});
