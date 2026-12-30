// Looking for a newer version and replacing this one (docs/desktop.md section 18.6). The releases and
// the files come from a server of the test on this computer, and the programs are only written down.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { UpdateState } from "../../shared/bridge.ts";
import { tc } from "../../ui/l10n/index.ts";
import { HostError } from "../host/client.ts";
import type { Start } from "./start.ts";
import { Updates, type UpdatesOptions } from "./updates.ts";

const OLD = "0.1.0-beta.0";
const NEW = "0.1.0-beta.1";
const DAY = 24 * 60 * 60_000;
type System = "linux" | "win32" | "darwin";
const ENDING = {
  linux: "linux-x64.tar.gz",
  win32: "windows-x64-setup.exe",
  darwin: "macos-x64.dmg",
};
const nameOf = (system: System, version = NEW) => `lemonade-${version}-${ENDING[system]}`;
const BYTES = Buffer.alloc(300_000, "a package of LEMON ");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

// ---- the server of the test -------------------------------------------------------------------

type Answer = (request: IncomingMessage, response: ServerResponse) => void;
const answers = new Map<string, Answer>();
const requests: { path: string; headers: IncomingMessage["headers"] }[] = [];
const paths = () => requests.map(({ path }) => path);
let server: Server;
let origin = "";

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push({ path, headers: request.headers });
    const answer = answers.get(path);
    if (answer) answer(request, response);
    else response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  return new Promise((done) => server.close(done));
});

const text = (body: string | Buffer): Answer => {
  return (_request, response) => void response.end(body);
};
/** Offers this version for every system, with a package that is as its SHA-256 says. */
function offer(version = NEW, bytes = BYTES): void {
  const names = (Object.keys(ENDING) as System[]).map((system) => nameOf(system, version));
  const assets = names.flatMap((name) => [
    { name, size: bytes.length },
    { name: `${name}.sha256`, size: 100 },
  ]);
  answers.set("/releases", text(JSON.stringify([{ tag_name: `v${version}`, assets }])));
  for (const name of names) {
    answers.set(`/site/download/v${version}/${name}`, text(bytes));
    answers.set(`/site/download/v${version}/${name}.sha256`, text(`${sha256(bytes)}  ${name}\n`));
  }
}

// ---- the program of the test ------------------------------------------------------------------

let box = "";
beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), "lemonade update 업데이트 "));
  answers.clear();
  requests.length = 0;
});
afterEach(() => rmSync(box, { recursive: true, force: true }));

const installedIn = (system: System) =>
  system === "win32"
    ? join(box, "Local", "Programs", "lemonade")
    : join(box, ".local", "opt", "lemonade");
const PROGRAM = { linux: "lemonade-bin", win32: "lemonade-app.exe", darwin: "lemonade-app" };

interface Rig {
  updates: Updates;
  states: UpdateState[];
  /** What was started to live on, and how often LEMON ended itself. */
  started: Start[];
  ended: () => number;
  opened: string[];
  ran: { program: string; args: readonly string[] }[];
  /** Goes on to this many milliseconds later. */
  pass: (ms: number) => Promise<void>;
  now: () => number;
  folder: string;
}

/** An installed LEMON of `system`. What one test needs otherwise is in `more`. */
function rig(system: System = "linux", more: Partial<UpdatesOptions> = {}, version = OLD): Rig {
  const installed = installedIn(system);
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, "lemonade-build.json"), JSON.stringify({ version }));
  const folder = join(box, "root", "app", "update");
  mkdirSync(join(box, "root", "app"), { recursive: true });
  const states: UpdateState[] = [];
  const started: Start[] = [];
  const opened: string[] = [];
  const ran: Rig["ran"] = [];
  let ends = 0;
  let time = 1_800_000_000_000;
  let waiting: { at: number; work: () => void }[] = [];
  const updates = new Updates({
    own: {
      packaged: true,
      execPath: join(installed, PROGRAM[system]),
      platform: system,
      home: box,
      env: { LOCALAPPDATA: join(box, "Local"), SystemRoot: "C:\\Windows" },
    },
    arch: "x64",
    version,
    folder,
    places: { releases: `${origin}/releases`, site: `${origin}/site` },
    fetch,
    clock: {
      now: () => time,
      later(ms, work) {
        const entry = { at: time + ms, work };
        waiting.push(entry);
        return () => void (waiting = waiting.filter((other) => other !== entry));
      },
    },
    // The system's own tar: the package of the test unpacks to what a package holds.
    async run(program, args) {
      ran.push({ program, args });
      const top = basename(args[1]!).replace(".tar.gz", "");
      const into = join(args[3]!, top);
      mkdirSync(into);
      writeFileSync(join(into, "install.sh"), "");
      const about = { version: top.replace(/^lemonade-|-linux-x64$/g, "") };
      writeFileSync(join(into, "lemonade-build.json"), JSON.stringify(about));
    },
    start: async (start) => void started.push(start),
    works: async () => false,
    holdsText: () => false,
    looks: () => true,
    send: (state) => states.push(state),
    open: async (page) => void opened.push(page),
    quit: () => void (ends += 1),
    log: () => undefined,
    ...more,
  });
  return {
    updates,
    states,
    started,
    ended: () => ends,
    opened,
    ran,
    async pass(ms) {
      const end = time + ms;
      for (;;) {
        const [next] = waiting.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at);
        if (!next) break;
        waiting = waiting.filter((other) => other !== next);
        time = next.at;
        next.work();
        await updates.settled();
      }
      time = end;
    },
    now: () => time,
    folder,
  };
}

const page = (version = NEW) => `${origin}/site/tag/v${version}`;
const found = (version = NEW, self = true) => ({
  state: "found",
  version,
  page: page(version),
  self,
});
/** The steps the page was told of, each once. */
const stepsOf = (states: readonly UpdateState[]) => [
  ...new Set(states.map((state) => (state.state === "working" ? state.step : state.state))),
];
/** The files of the folder of the updates, none when it is not there. */
const filesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : []);
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof HostError ? error.code : error),
  );

// ---- looking ----------------------------------------------------------------------------------

describe("looking for a newer version", () => {
  it("is done at the start and once a day, and says nothing but the name and the version", async () => {
    const { updates, states, pass } = rig();
    offer();
    await updates.start(false);
    expect(states).toEqual([found()]);
    expect(updates.current).toEqual(found());
    expect(paths()).toEqual(["/releases"]);
    const { headers } = requests[0]!;
    expect(headers["user-agent"]).toBe(`LEMON/${OLD}`);
    for (const name of ["cookie", "authorization", "referer", "origin", "from"])
      expect(headers[name], name).toBeUndefined();
    expect(headers["accept-language"] ?? "*").toBe("*");
    await pass(DAY - 60_000);
    expect(paths()).toHaveLength(1);
    await pass(60 * 60_000);
    expect(paths()).toHaveLength(2);
    await pass(DAY * 2);
    expect(paths()).toHaveLength(4);
    updates.end();
    await pass(DAY * 2);
    expect(paths()).toHaveLength(4);
    expect(states).toEqual([found()]);
  });

  it("finds nothing in a release without the package of this system", async () => {
    offer();
    answers.set(
      "/releases",
      text(JSON.stringify([{ tag_name: "v0.2.0", assets: [{ name: "x.vsix", size: 5 }] }])),
    );
    const { updates, states } = rig();
    await updates.start(false);
    expect(updates.current).toEqual({ state: "none" });
    expect(states).toEqual([]);
  });

  it("is quiet when it fails, and waits a day", async () => {
    const failing: Answer[] = [
      (_request, response) => void response.writeHead(403).end('{"message":"rate limit"}'),
      text("<html>Sign in to this network</html>"),
      (_request, response) => void response.destroy(),
      text('{"message":"moved"}'),
    ];
    const { updates, states, pass } = rig();
    answers.set("/releases", failing[0]!);
    await updates.start(false);
    for (const answer of failing.slice(1)) {
      const before = paths().length;
      answers.set("/releases", answer);
      await pass(DAY - 60 * 60_000);
      expect(paths()).toHaveLength(before);
      await pass(60 * 60_000);
      expect(paths()).toHaveLength(before + 1);
    }
    expect(states).toEqual([]);
    expect(await updates.act("look")).toEqual({ state: "none" });
    // What was found before is still known when a later look has no answer.
    offer();
    await updates.act("look");
    answers.set("/releases", failing[2]!);
    expect(await updates.act("look")).toEqual(found());
  });

  it("is not done by itself with the setting off, and is when the page asks", async () => {
    offer();
    let looks = false;
    const { updates, pass } = rig("linux", { looks: () => looks });
    await updates.start(false);
    await pass(DAY * 3);
    expect(paths()).toEqual([]);
    expect(await updates.act("look")).toEqual(found());
    expect(paths()).toEqual(["/releases"]);
    // Turned on again, it does not wait for the next start.
    looks = true;
    await pass(DAY + 60 * 60_000);
    expect(paths()).toHaveLength(2);
  });

  it("asks nobody where the network is not to be used", async () => {
    offer();
    const { updates } = rig("linux", { fetch: null });
    await updates.start(false);
    expect(await updates.act("look")).toEqual({ state: "none" });
    expect(paths()).toEqual([]);
  });

  it("says whether this program can replace itself", async () => {
    offer();
    const own = (system: System, more: object) => {
      const { execPath, ...rest } = {
        execPath: join(installedIn(system), PROGRAM[system]),
        platform: system,
        home: box,
        env: { LOCALAPPDATA: join(box, "Local") },
      };
      return { own: { packaged: true, execPath, ...rest, ...more } };
    };
    const selfOf = async (system: System, more: Partial<UpdatesOptions> = {}) => {
      const state = await rig(system, more).updates.act("look");
      return state.state === "found" && state.self;
    };
    expect(await selfOf("linux")).toBe(true);
    expect(await selfOf("win32")).toBe(true);
    expect(await selfOf("darwin")).toBe(false);
    expect(await selfOf("linux", own("linux", { packaged: false }))).toBe(false);
    mkdirSync(join(box, "elsewhere"));
    const elsewhere = { execPath: join(box, "elsewhere", "lemonade-bin") };
    expect(await selfOf("linux", own("linux", elsewhere))).toBe(false);
    expect(await selfOf("linux", { mayWrite: async () => false })).toBe(false);
  });

  it("opens the page of the release it found", async () => {
    offer();
    const { updates, opened } = rig("darwin");
    expect(await refusal(updates.act("page"))).toBe("update.refused.nothing");
    await updates.act("look");
    expect(await updates.act("page")).toEqual(found(NEW, false));
    expect(opened).toEqual([page()]);
  });
});

// ---- replacing --------------------------------------------------------------------------------

describe("Update and restart", () => {
  it("gets the package, checks it and starts its installer on Linux", async () => {
    offer();
    const { updates, states, started, ended, ran, folder, now } = rig("linux");
    await updates.act("look");
    states.length = 0;
    const size = BYTES.length;
    const working = { state: "working", version: NEW, of: size };
    expect(await updates.act("apply")).toEqual({ ...working, step: "getting", got: 0 });
    await updates.settled();
    expect(stepsOf(states)).toEqual(["getting", "checking", "installing"]);
    const got = states.flatMap((state) => (state.state === "working" ? [state.got] : []));
    expect(got).toEqual([...got].sort((a, b) => a - b));
    expect(got[0]).toBe(0);
    expect(states.at(-1)).toEqual({ ...working, step: "installing", got: size });
    const file = join(folder, nameOf("linux"));
    const unpacked = join(folder, "unpacked");
    expect(ran).toEqual([{ program: "tar", args: ["-xzf", file, "-C", unpacked] }]);
    const installer = join(unpacked, `lemonade-${NEW}-linux-x64`, "install.sh");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      program: "/bin/sh",
      args: [
        "-c",
        'sh "$1"; exec "$2" --updated',
        "lemonade-update",
        installer,
        join(installedIn("linux"), "lemonade-app"),
      ],
      cwd: box,
    });
    expect(ended()).toBe(1);
    const note = JSON.parse(readFileSync(join(folder, "note.json"), "utf8"));
    expect(note).toEqual({ v: 1, version: NEW, tag: `v${NEW}`, size, at: now() });
  });

  it("starts the setup program without a window on Windows", async () => {
    offer();
    const { updates, started, ended, ran, folder } = rig("win32");
    await updates.act("look");
    await updates.act("apply");
    await updates.settled();
    expect(ran).toEqual([]);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      program: "C:\\Windows\\System32\\cmd.exe",
      env: {
        LEMONADE_SETUP: join(folder, nameOf("win32")),
        LEMONADE_PROGRAM: join(installedIn("win32"), "lemonade-app.exe"),
      },
      cwd: box,
      verbatim: true,
    });
    expect(started[0]!.args.at(-1)).toContain('"!LEMONADE_SETUP!" --quiet');
    expect(readFileSync(join(folder, nameOf("win32")))).toEqual(BYTES);
    expect(ended()).toBe(1);
  });

  it("is told of the bytes as they come", async () => {
    offer();
    const half = BYTES.length / 2;
    let rest = () => undefined as void;
    answers.set(`/site/download/v${NEW}/${nameOf("linux")}`, (_request, response) => {
      response.writeHead(200, { "content-length": BYTES.length });
      response.write(BYTES.subarray(0, half));
      rest = () => void response.end(BYTES.subarray(half));
    });
    let time = 0;
    const clock = { now: () => (time += 1_000), later: () => () => undefined };
    const { updates, states } = rig("linux", { clock });
    await updates.act("look");
    await updates.act("apply");
    const isHalf = () => states.some((s) => s.state === "working" && s.got === half);
    for (let i = 0; i < 500 && !isHalf(); i++) await new Promise((done) => setTimeout(done, 10));
    expect(updates.current).toMatchObject({ step: "getting", got: half, of: BYTES.length });
    rest();
    await updates.settled();
    expect(stepsOf(states)).toEqual(["found", "getting", "checking", "installing"]);
  });

  it("is refused while work runs, when nothing is found, and where LEMON is not installed", async () => {
    offer();
    let works = true;
    const { updates, states, started } = rig("linux", { works: async () => works });
    expect(await refusal(updates.act("apply"))).toBe("update.refused.nothing");
    await updates.act("look");
    expect(await refusal(updates.act("apply"))).toBe("update.refused.works");
    expect(states).toEqual([found()]);
    expect(paths()).toEqual(["/releases"]);
    works = false;
    await updates.act("apply");
    await updates.settled();
    expect(started).toHaveLength(1);
    const mac = rig("darwin");
    await mac.updates.act("look");
    expect(await refusal(mac.updates.act("apply"))).toBe("update.refused.self");
    expect(mac.started).toEqual([]);
  });

  it("begins once, however often it is pressed", async () => {
    offer();
    const { updates, started, ended } = rig("linux");
    await updates.act("look");
    await Promise.all([updates.act("apply"), updates.act("apply"), updates.act("look")]);
    expect(await updates.act("apply")).toMatchObject({ state: "working" });
    await updates.settled();
    expect([started.length, ended()]).toEqual([1, 1]);
    expect(paths().filter((path) => path.endsWith(".tar.gz"))).toHaveLength(1);
  });

  it("does not install over work that was started meanwhile, and keeps the package", async () => {
    offer();
    const counts = [false, true, false, false];
    const { updates, started, ended, folder } = rig("linux", {
      works: async () => counts.shift() ?? false,
    });
    await updates.act("look");
    await updates.act("apply");
    await updates.settled();
    expect(updates.current).toMatchObject({
      state: "failed",
      why: { code: "update.refused.works" },
    });
    expect([started.length, ended()]).toEqual([0, 0]);
    expect(filesIn(folder)).toContain(nameOf("linux"));
    await updates.act("apply");
    await updates.settled();
    expect([started.length, ended()]).toEqual([1, 1]);
    // It was there whole, so nothing was fetched again.
    expect(paths().filter((path) => path.includes("/download/"))).toHaveLength(2);
  });

  it("does not install over text that was typed meanwhile, and keeps the package", async () => {
    offer();
    let holds = true;
    const { updates, started, ended, folder } = rig("linux", { holdsText: () => holds });
    await updates.act("look");
    await updates.act("apply");
    await updates.settled();
    expect(updates.current).toMatchObject({
      state: "failed",
      why: { code: "closing.unsaved.refused" },
    });
    expect([started.length, ended()]).toEqual([0, 0]);
    expect(filesIn(folder)).toContain(nameOf("linux"));
    holds = false;
    await updates.act("apply");
    await updates.settled();
    expect([started.length, ended()]).toEqual([1, 1]);
    // It was there whole, so nothing was fetched again.
    expect(paths().filter((path) => path.includes("/download/"))).toHaveLength(2);
  });

  /** Presses the button with these answers, and says why it failed. */
  async function failing(rigged: Rig): Promise<string> {
    const { updates, started, ended, folder } = rigged;
    await updates.act("look");
    await updates.act("apply");
    await updates.settled();
    const state = updates.current;
    expect(state).toMatchObject({ state: "failed", version: NEW, page: page(), self: true });
    expect([started.length, ended()]).toEqual([0, 0]);
    expect(filesIn(folder)).toEqual([]);
    return state.state === "failed" ? state.why.code : "";
  }

  it("fails and leaves nothing when the package is not the one of its SHA-256", async () => {
    offer();
    const other = Buffer.from(BYTES);
    other[1000]! ^= 1;
    answers.set(`/site/download/v${NEW}/${nameOf("linux")}`, text(other));
    const rigged = rig("linux");
    expect(await failing(rigged)).toBe("update.failed.wrong");
    // It can be pressed again.
    offer();
    await rigged.updates.act("apply");
    await rigged.updates.settled();
    expect(rigged.started).toHaveLength(1);
  });

  it("fails and leaves nothing when the download is cut off", async () => {
    offer();
    const path = `/site/download/v${NEW}/${nameOf("linux")}`;
    const part = BYTES.subarray(0, 100_000);
    for (const cut of [
      ((_request, response) => {
        response.writeHead(200, { "content-length": BYTES.length });
        response.write(part, () => response.destroy());
      }) as Answer,
      // One that ends well and is too short, and one that does not end.
      text(part),
      text(Buffer.concat([BYTES, BYTES])),
      ((_request, response) => void response.writeHead(404).end("no")) as Answer,
    ]) {
      answers.set(path, cut);
      expect(await failing(rig("linux"))).toBe("update.failed.get");
    }
    offer();
    answers.set(`${path}.sha256`, text("<html>Sign in to this network</html>"));
    expect(await failing(rig("linux"))).toBe("update.failed.get");
    answers.set(`${path}.sha256`, text(`${sha256(BYTES)}  another.tar.gz\n`));
    expect(await failing(rig("linux"))).toBe("update.failed.get");
  });

  it("fails when the archive does not unpack to the version it names", async () => {
    offer();
    const top = `lemonade-${NEW}-linux-x64`;
    const unpacks =
      (files: Record<string, string>) => async (_: string, args: readonly string[]) => {
        for (const [name, content] of Object.entries(files)) {
          const path = join(args[3]!, name);
          mkdirSync(join(path, ".."), { recursive: true });
          writeFileSync(path, content);
        }
      };
    const about = JSON.stringify({ version: NEW });
    const whole = { [`${top}/install.sh`]: "", [`${top}/lemonade-build.json`]: about };
    for (const run of [
      () => Promise.reject(new Error("tar: not an archive")),
      unpacks({}),
      unpacks({ [`${top}/lemonade-build.json`]: about }),
      unpacks({ [`${top}/install.sh`]: "" }),
      unpacks({ ...whole, [`${top}/lemonade-build.json`]: JSON.stringify({ version: OLD }) }),
      unpacks({ ...whole, "another/file": "" }),
    ])
      expect(await failing(rig("linux", { run }))).toBe("update.failed.unpack");
  });

  it("fails and stays open when the installer does not start", async () => {
    offer();
    const start = () => Promise.reject(new Error("ENOENT"));
    expect(await failing(rig("linux", { start }))).toBe("update.failed.start");
  });

  it("fails when the folder cannot be written", async () => {
    offer();
    const rigged = rig("linux");
    writeFileSync(join(box, "file"), "");
    const { updates } = rig("linux", { folder: join(box, "file", "update") });
    await updates.act("look");
    await updates.act("apply");
    await updates.settled();
    expect(updates.current).toMatchObject({ state: "failed", why: { code: "update.failed.save" } });
    expect(rigged.started).toEqual([]);
  });

  it("ends with the window: nothing is installed after it", async () => {
    offer();
    let asked = () => undefined as void;
    const isAsked = new Promise<void>((done) => (asked = done));
    answers.set(`/site/download/v${NEW}/${nameOf("linux")}`, (_request, response) => {
      response.writeHead(200, { "content-length": BYTES.length });
      response.write(BYTES.subarray(0, 1000), asked);
    });
    const { updates, states, started, ended } = rig("linux");
    await updates.act("look");
    await updates.act("apply");
    await isAsked;
    updates.end();
    await updates.settled();
    expect([started.length, ended()]).toEqual([0, 0]);
    expect(states.at(-1)).toMatchObject({ state: "working" });
  });
});

// ---- after the restart ------------------------------------------------------------------------

describe("LEMON after an update", () => {
  /** An update that was begun: its note and its files are there. */
  async function begun(system: System = "linux"): Promise<Rig> {
    offer();
    const before = rig(system);
    await before.updates.act("look");
    await before.updates.act("apply");
    await before.updates.settled();
    expect(filesIn(before.folder)).toContain("note.json");
    requests.length = 0;
    return before;
  }

  it("removes the note and the files in the new version", async () => {
    await begun();
    const { updates, states, folder } = rig("linux", {}, NEW);
    await updates.start(true);
    expect(filesIn(folder)).toEqual([]);
    expect(updates.current).toEqual({ state: "none" });
    expect(states).toEqual([]);
  });

  it("says in the old version that the installer failed, once, and names the page", async () => {
    await begun();
    const again = rig("linux");
    await again.updates.start(true);
    const why = {
      code: "update.failed.install",
      args: { version: NEW, page: page() },
      text: expect.stringContaining(page()),
    };
    const failed = { state: "failed", version: NEW, page: page(), self: true, why };
    // The look at the start finds the same version and does not take the sentence away.
    expect(paths()).toEqual(["/releases"]);
    expect(again.states).toEqual([failed]);
    // The package is there whole: the next try fetches nothing.
    expect(filesIn(again.folder)).not.toContain("note.json");
    await again.updates.act("apply");
    await again.updates.settled();
    expect(again.started).toHaveLength(1);
    expect(paths()).toEqual(["/releases"]);
  });

  it("says it one time only, and the files go with the next start", async () => {
    await begun();
    await rig("linux").updates.start(true);
    const next = rig("linux");
    await next.updates.start(false);
    expect(next.states).toEqual([found()]);
    expect(filesIn(next.folder)).toEqual([]);
  });

  it("goes on to what the person asks for after the failure", async () => {
    await begun();
    const { updates } = rig("linux");
    await updates.start(true);
    expect(await updates.act("look")).toEqual(found());
    offer("0.1.0");
    await begun();
    offer("0.1.0");
    const other = rig("linux");
    await other.updates.start(true);
    // A version newer than the one that failed is news.
    expect(other.updates.current).toEqual(found("0.1.0"));
  });

  it("leaves the files alone while the installer may still be at work", async () => {
    // A conversation called while LEMON was closed for the update, and its hook opened the old version.
    await begun();
    const { updates, folder, pass } = rig("linux");
    await updates.start(false);
    expect(updates.current).toMatchObject({ state: "working", version: NEW, step: "installing" });
    expect(await updates.act("apply")).toMatchObject({ state: "working", step: "installing" });
    expect(filesIn(folder)).toContain("note.json");
    await pass(10 * 60_000);
    expect(updates.current).toMatchObject({
      state: "failed",
      why: { code: "update.failed.install" },
    });
  });

  it("keeps the sentence for the next start when the window is closed at once", async () => {
    await begun();
    const closed = rig("linux");
    closed.updates.end();
    await closed.updates.start(true);
    expect(paths()).toEqual([]);
    expect(filesIn(closed.folder)).toContain("note.json");
  });

  it("is not misled by a note that nobody can read", async () => {
    offer();
    const good = { v: 1, version: NEW, tag: `v${NEW}`, size: 5, at: 1 };
    for (const note of ["", "[]", JSON.stringify({ ...good, tag: "../x" })]) {
      const { updates, folder } = rig("linux");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "note.json"), note);
      await updates.start(true);
      expect(updates.current).toEqual(found());
      expect(filesIn(folder)).toEqual([]);
    }
  });
});

describe("the sentences", () => {
  it("are in the texts of the app as the program has them", async () => {
    const { SENTENCES } = await import("./updates.ts");
    for (const say of SENTENCES) expect(tc({ ...say, text: "not known" })).toBe(say.text);
  });
});
