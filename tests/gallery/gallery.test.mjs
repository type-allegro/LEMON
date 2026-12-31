// The gallery itself: its played host speaks as the real one does, every whole window has a state, the
// table says what is missing and what nobody explained, and a run of the tool gives pictures and
// leaves nothing behind (docs/desktop.md chapter 10).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { describe, test } from "node:test";
import { scratch } from "../host.mjs";
import { sampleOf, addressOf } from "../ui/sample.ts";
import { TABLE, wholeNames } from "../ui/table.ts";
import { dayOf, hostOf, writePlayer } from "./host.mjs";
import { REASONS } from "./reasons.mjs";
import { planOf } from "./scenes.mjs";
import { chosen, STATES } from "./states.mjs";
import { json, markdown, tableOf } from "./table.mjs";

const root = resolve(import.meta.dirname, "..", "..");
const VERSION = "1.2.3";

/** A folder with the program of the played host, and a client that speaks with it. */
function played(t) {
  const dir = scratch("gallery-test");
  const data = join(dir, "data");
  mkdirSync(data);
  const program = writePlayer(join(dir, "lemonade-host"));
  const children = [];
  t.after(() => {
    for (const child of children) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (command) => {
    const child = spawn(program, [command, "--root", data], { stdio: ["pipe", "pipe", "inherit"] });
    children.push(child);
    child.over = once(child, "exit").then(([code]) => code);
    return child;
  };
  const client = () => {
    const child = run("client");
    const waits = new Map();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line);
      waits.get(id)?.({ result, error });
    });
    let last = 0;
    const call = (method, params = {}) =>
      new Promise((done) => {
        last += 1;
        waits.set(last, done);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: last, method, params })}\n`);
      });
    return { child, call };
  };
  return { host: hostOf(data, VERSION), run, client };
}

describe("the played host", () => {
  const shot = { draft: "lite:run" };

  test("answers with the day of the draft", async (t) => {
    const { host, client } = played(t);
    host.tell(shot.draft, "en", dayOf(shot, "en", "light"));
    const { call } = client();
    const { result: hello } = await call("hello");
    assert.deepEqual([hello.protocol, hello.version, hello.app], [1, VERSION, 1]);
    const { result: state } = await call("app.state");
    const { state: told } = sampleOf(addressOf(shot.draft), "en");
    assert.deepEqual(
      state.requests.map(({ id }) => id),
      told.requests.map(({ id }) => id),
    );
    assert.deepEqual(state.projects, told.projects);
  });

  test("tells the window at once that the tool changed the day", async (t) => {
    const { host, client } = played(t);
    host.tell(shot.draft, "en", dayOf(shot, "en", "light"));
    const { call } = client();
    const { result: state } = await call("app.state");
    const quiet = await call("journal.wait", { after: state.seq, timeoutMs: 60 });
    assert.deepEqual(quiet.result.changed, []);
    const waits = call("journal.wait", { after: state.seq, timeoutMs: 20_000 });
    host.put({ running: 3 });
    const { result: news } = await waits;
    assert.ok(news.seq > state.seq && news.changed.length > 0);
    assert.equal((await call("app.state")).result.running, 3);
  });

  test("refuses with a code, stays when it is asked to, and says why none starts", async (t) => {
    const { host, run, client } = played(t);
    const day = dayOf(shot, "en", "light");
    host.tell(shot.draft, "en", day, { version: "0.0.9", stays: true });
    host.put(
      {},
      {},
      {
        answers: {
          "call.forget": { error: { message: "No.", code: "call.refused.works", args: {} } },
        },
      },
    );
    const { call } = client();
    assert.equal((await call("hello")).result.version, "0.0.9");
    const { error } = await call("call.forget");
    assert.deepEqual(error.data.coded, { code: "call.refused.works", args: {}, text: "No." });
    await call("shutdown");
    assert.ok((await call("app.state")).result);
    host.tell(shot.draft, "en", day, { version: "0.0.9", stays: false });
    assert.equal((await call("app.state")).result.running, 1);
    const why = { code: "start.failed.newer", args: { folder: "/x" }, text: "" };
    host.tell(shot.draft, "en", day, { why });
    assert.equal(await run("serve").over, 1);
    const asked = run("why");
    let said = "";
    asked.stdout.on("data", (piece) => (said += piece));
    await once(asked, "close");
    assert.deepEqual(JSON.parse(said), why);
  });

  test("ends with its connections, and does not start again", async (t) => {
    const { host, run, client } = played(t);
    host.tell(shot.draft, "en", dayOf(shot, "en", "light"));
    const { child, call } = client();
    await call("hello");
    host.kill();
    void call("app.state");
    assert.equal(await child.over, 1);
    assert.equal(await run("client").over, 5);
    assert.equal(await run("serve").over, 1);
  });
});

describe("the states", () => {
  test("every whole window of the table has one, by its own name", () => {
    const drawn = TABLE.map(({ draft }) => draft.replaceAll(":", "-"));
    const windows = TABLE.map(({ name }) => name).filter((name) => drawn.includes(name));
    const states = STATES.filter(({ host }) => host === "played");
    assert.deepEqual(new Set(states.map(({ name }) => name)), new Set([...windows, ...wholeNames]));
    assert.equal(new Set(STATES.map(({ name }) => name)).size, STATES.length);
    assert.ok(states.every(({ shot }) => !("piece" in shot) && !("of" in shot)));
  });

  test("names choose them, and an unknown one is an error", () => {
    assert.equal(chosen([]).length, STATES.length);
    assert.deepEqual(
      chosen(["lite-ask"]).map(({ name }) => name),
      ["lite-ask"],
    );
    assert.ok(chosen(["real-*"]).every(({ host }) => host === "real"));
    assert.throws(() => chosen(["lite-ask", "nobody"]), /nobody/);
  });

  test("a reason is for a state there is", () => {
    const names = new Set(STATES.map(({ name }) => name));
    assert.deepEqual(
      Object.keys(REASONS).filter((name) => !names.has(name)),
      [],
    );
  });

  test("the longest plan of the sample is one the host takes", () => {
    const { input, reports } = planOf("lite-long");
    const steps = input.features.flatMap((feature) => feature.steps);
    const ids = new Set(steps.map(({ id }) => id));
    assert.ok(input.features.every(({ name }) => name.length <= 40));
    assert.ok(reports.every(({ step, text = "" }) => ids.has(step) && text.length <= 60));
    assert.ok(steps.every(({ after }) => after.every((id) => ids.has(id))));
  });
});

describe("the table", () => {
  const languages = ["en"];
  const themes = ["light", "dark"];
  const states = [
    { name: "known", draft: "lite:ask", host: "played" },
    { name: "grown", draft: "lite:run", host: "played" },
    { name: "open", draft: "lite:done", host: "real", how: ["click | here"] },
    { name: "half", draft: "lite:far", host: "played" },
    { name: "never", draft: "lite:free", host: "played" },
  ];
  const picture = (name, theme, share, more = {}) => ({
    ...{ name, language: "en", theme, share, problems: [], steps: ["press Enter"] },
    ...{ file: `${name}-${theme}.png`, difference: `${name}-${theme}-difference.png`, ...more },
  });
  const pictures = [
    ...[picture("known", "light", 0.3), picture("known", "dark", 0.31)],
    ...[picture("grown", "light", 0.02), picture("grown", "dark", 0.05)],
    ...[picture("open", "light", 0.01, { problems: ["error: x"] }), picture("open", "dark", 0.01)],
    picture("half", "light", 0),
  ];
  const failures = [{ name: "never", language: "en", message: "no such button" }];
  const reasons = {
    known: { share: 0.31, why: "The map is laid out anew." },
    grown: { share: 0.02, why: "A line is thinner." },
  };
  const run = { commit: "c0", program: "Electron 1", made: "2026-01-01T00:00:00.000Z" };
  const table = tableOf({ states, languages, themes, pictures, failures }, reasons);

  test("lists first what nobody explained, also when more differs than was explained", () => {
    assert.deepEqual(
      table.rows.filter(({ own }) => own.length > 0).map(({ name }) => name),
      ["grown", "open", "half", "known"],
    );
    const text = markdown(table, run);
    const [open, known] = ["Differences without a reason", "Differences with a reason"].map(
      (head) => text.indexOf(`## ${head}`),
    );
    assert.ok(open > 0 && open < known);
    const places = ["grown", "open", "half", "known"].map((name) =>
      text.lastIndexOf(`| ${name} |`),
    );
    assert.ok(places.slice(0, 3).every((place) => place > open && place < known));
    assert.ok(places[3] > known);
    assert.ok(!text.includes("A line is thinner."));
    assert.match(text, /The map is laid out anew\./);
  });

  test("says what was not reached, and what lacks a picture without a word", () => {
    assert.deepEqual(
      table.missing.map(({ name, message }) => [name, message]),
      [
        ["half", "No picture: en dark"],
        ["never", "no such button"],
      ],
    );
    const text = markdown(table, run, ["the process 7"]);
    assert.match(text, /## Not reached[^#]*\| never \| no such button \|/);
    assert.match(text, /## Left behind\n\n- the process 7/);
    assert.match(text, /## Errors in the page[^#]*\| open en light \| error: x \|/);
    assert.match(text, /click \\\| here/);
  });

  test("has for programs an entry for each picture", () => {
    const { commit, pictures: entries, missing } = json(table, run);
    assert.equal(commit, "c0");
    assert.equal(entries.length, pictures.length);
    assert.equal(missing.length, 2);
    const entry = entries.find(({ state, theme }) => state === "known" && theme === "dark");
    assert.deepEqual(
      [entry.draft, entry.host, entry.how, entry.share, entry.picture, entry.commit, entry.program],
      ["lite:ask", "played", ["press Enter"], 0.31, "known-dark.png", "c0", "Electron 1"],
    );
    assert.equal(entry.reason, "The map is laid out anew.");
  });
});

// The tool takes its pictures on Linux alone, and says so on another system.
const ONLY_LINUX = process.platform !== "linux" && "the tool runs on Linux";

describe("a run", { skip: ONLY_LINUX }, () => {
  const tool = (words, env) =>
    spawnSync(process.execPath, [join(root, "scripts", "gallery.mjs"), ...words], {
      ...{ cwd: root, encoding: "utf8", env: { ...process.env, ...env } },
    });

  test("wants a folder, and names it knows", (t) => {
    const folder = scratch("gallery-test");
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (const words of [[], [folder, "nobody"], [folder, "--theme=blue"], [folder, "--what=1"]])
      assert.equal(tool(words).status, 2, words.join(" "));
    const none = tool([folder, "lite-start", `--app=${join(folder, "none")}`]);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /missing .*none/);
  });

  test("takes what was named with both hosts, and leaves nothing behind", (t) => {
    const folder = scratch("gallery-test");
    const temp = mkdtempSync(join(tmpdir(), "lemon-"));
    t.after(() => {
      for (const place of [folder, temp]) rmSync(place, { recursive: true, force: true });
    });
    const words = ["lite-start", "real-setup-mode", "--language=en", "--theme=light"];
    const done = tool([folder, ...words], { TMPDIR: temp });
    assert.equal(done.status, 0, done.stdout + done.stderr);
    const { pictures, left, missing } = JSON.parse(
      readFileSync(join(folder, "index.json"), "utf8"),
    );
    assert.deepEqual([left, missing], [[], []]);
    assert.deepEqual(pictures.map(({ state, host }) => `${state} ${host}`).sort(), [
      "lite-start played",
      "real-setup-mode real",
    ]);
    // The same data, size, language and brightness: nearly nothing is left that differs.
    for (const { share, picture, difference } of pictures) {
      assert.ok(share < 0.01, `${picture} ${share}`);
      assert.ok(existsSync(join(folder, picture)) && existsSync(join(folder, difference)));
    }
    assert.deepEqual(readdirSync(temp), []);
  });

  test("ends with an error when a state is not reached, and leaves the package as it is", (t) => {
    const folder = scratch("gallery-test");
    const temp = mkdtempSync(join(tmpdir(), "lemon-"));
    t.after(() => {
      for (const place of [folder, temp]) rmSync(place, { recursive: true, force: true });
    });
    // A package whose program ends at once.
    const made = join(folder, "package");
    const files = {
      program: "#!/bin/sh\nexit 3\n",
      "resources/bin/lemonade-host": "#!/bin/sh\nexit 3\n",
      "resources/app/package.json": JSON.stringify({ version: VERSION }),
      "lemonade-build.json": JSON.stringify({ commit: "c1" }),
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(made, path, ".."), { recursive: true });
      writeFileSync(join(made, path), text, { mode: 0o755 });
    }
    const words = [
      "lite-start",
      "--language=en",
      "--theme=light",
      `--app=${join(made, "program")}`,
    ];
    const done = tool([folder, ...words], { TMPDIR: temp });
    assert.equal(done.status, 1, done.stdout + done.stderr);
    const { pictures, missing, left, program } = JSON.parse(
      readFileSync(join(folder, "index.json"), "utf8"),
    );
    assert.deepEqual([pictures, left], [[], []]);
    assert.deepEqual(
      missing.map(({ name }) => name),
      ["lite-start"],
    );
    assert.equal(program, "package, built from c1");
    for (const [path, text] of Object.entries(files))
      assert.equal(readFileSync(join(made, path), "utf8"), text);
    assert.deepEqual(readdirSync(temp), []);
  });
});
