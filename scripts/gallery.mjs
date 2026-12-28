#!/usr/bin/env node
// Pictures of the real program beside the approved drafts (docs/desktop.md chapters 10, 13 and 14).
//   node scripts/gallery.mjs <folder> [names…] [--language=en,ko] [--theme=light,dark] [--app=<program>]
//     [--wide] [--controls]
// Every whole window of tests/ui/table.ts is shown with a played host that has the data of its draft,
// and the scenes of tests/gallery/scenes.mjs with the real host. Each is also shown in a window of
// 480 px and with an interface of 200%, unless --wide is given, and everything on the screen is
// measured: contrast, text that is cut, covered or over another one (chapter 15). --controls also
// looks for the name and the visible focus of each control. The folder gets the pictures, index.md and
// index.json. Names choose states, `pro-*` all that begin so. --app takes the program of a package
// (node scripts/package.mjs) in the place of this checkout. On Linux it runs under xvfb-run.
import { execFileSync, fork, spawnSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(import.meta.dirname, "..");
const USAGE =
  "node scripts/gallery.mjs <folder> [names…] [--language=en,ko] [--theme=light,dark] [--app=<program>] [--wide] [--controls]";
const wrong = (message, code = 2) => {
  console.error(`gallery: ${message}`);
  process.exit(code);
};

// ---- what is asked for ------------------------------------------------------------------------

const args = process.argv.slice(2);
const words = args.filter((arg) => !arg.startsWith("--"));
const options = new Map(
  args.filter((arg) => arg.startsWith("--")).map((arg) => arg.slice(2).split(/=(.*)/s, 2)),
);
const ALL = { language: ["en", "ko"], theme: ["light", "dark"] };
const list = (name) => {
  const given = options.get(name)?.split(",") ?? ALL[name];
  const other = given.find((one) => !ALL[name].includes(one));
  if (other !== undefined) wrong(`--${name} is ${ALL[name].join(" or ")}, not "${other}"`);
  return given;
};
if (words.length === 0) wrong(USAGE);
for (const name of options.keys())
  if (!["language", "theme", "app", "wide", "controls"].includes(name))
    wrong(`--${name} is not known. ${USAGE}`);
const languages = list("language");
const themes = list("theme");
const sizes = !options.has("wide");
const controls = options.has("controls");
const app = options.has("app") ? resolve(options.get("app") ?? "") : null;
const [target, ...names] = words;
const folder = resolve(target);
process.chdir(root);

const { chosen } = await import("../tests/gallery/states.mjs");
let states;
try {
  states = chosen(names);
} catch (error) {
  wrong(error.message);
}

// ---- where it runs ----------------------------------------------------------------------------

if (process.platform !== "linux") wrong("this tool runs on Linux", 1);
// The windows stay off the screen of the person. The largest is wider than the usual screen of Xvfb.
if (!process.env.LEMON_E2E_XVFB && !process.env.LEMON_E2E_HEADED) {
  const same = [
    ...[folder, ...names, `--language=${languages}`, `--theme=${themes}`],
    ...(app === null ? [] : [`--app=${app}`]),
    ...(sizes ? [] : ["--wide"]),
    ...(controls ? ["--controls"] : []),
  ];
  const again = spawnSync(
    "xvfb-run",
    [
      ...["-a", "-s", "-screen 0 2560x1600x24"],
      ...[process.execPath, import.meta.filename, ...same],
    ],
    { stdio: "inherit", env: { ...process.env, LEMON_E2E_XVFB: "1" } },
  );
  if (again.error)
    wrong("xvfb-run is missing. LEMON_E2E_HEADED=1 opens the windows on this screen", 1);
  process.exit(again.status ?? 1);
}

const HOST = join("resources", "bin", "lemonade-host");
const packageOf = app && dirname(app);
const needed = app
  ? [
      [app, "the packaged program (node scripts/package.mjs)"],
      [join(packageOf, HOST), "the host of the package"],
    ]
  : [
      ["dist/app/desktop/main.js", "the main process (npx tsc -p desktop)"],
      ["dist/ui/index.html", "the page (npx vite build)"],
      ["target/debug/lemonade-host", "the host (cargo build --locked)"],
    ];
for (const [path, what] of needed)
  if (!existsSync(resolve(root, path))) wrong(`missing ${path}, ${what}`, 1);

const git = (...words) => execFileSync("git", words, { cwd: root, encoding: "utf8" }).trim();
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const { version } = read(app ? join(packageOf, "resources/app/package.json") : "package.json");
const run = {
  commit: git("rev-parse", "HEAD") + (git("status", "--porcelain") ? ", with changes" : ""),
  program: app
    ? `${basename(packageOf)}, built from ${read(join(packageOf, "lemonade-build.json")).commit}`
    : `Electron ${read("node_modules/electron/package.json").version} with this checkout, ${version}`,
  made: new Date().toISOString(),
};

// ---- the run ----------------------------------------------------------------------------------

mkdirSync(folder, { recursive: true });
/**
 * Everything a run makes beside its pictures lies in these two. The name is short: a program puts a
 * socket far below it, and the path of a socket has 107 letters at most.
 */
const temp = realpathSync(mkdtempSync(join(tmpdir(), "lemon-g-")));
const copy = join(root, "target", "gallery", basename(temp));

const { writePlayer } = await import("../tests/gallery/host.mjs");
const { findProcesses } = await import("../tests/e2e/app.mjs");
const player = writePlayer(join(temp, "player", "lemonade-host"));
if (app && states.some(({ host }) => host === "played")) {
  // The package brings its host. The copy has the played one in its place.
  cpSync(packageOf, copy, {
    ...{ recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE },
  });
  rmSync(join(copy, HOST));
  writePlayer(join(copy, HOST));
}
const PROGRAMS = {
  played: { LEMON_TEST_HOST: player, ...(app && { LEMONADE_TEST_APP: join(copy, basename(app)) }) },
  real: app ? { LEMON_TEST_HOST: join(packageOf, HOST), LEMONADE_TEST_APP: app } : {},
};

const pictures = [];
const failures = [];
/** Takes the states of one host. The process ends by itself, also when it breaks. */
const part = (host, names) =>
  new Promise((done) => {
    const what = { host, names, languages, themes, sizes, controls, folder, version };
    const work = JSON.stringify(what);
    const child = fork(join(root, "tests", "gallery", "take.mjs"), [work], {
      env: { ...process.env, LEMON_TEST_TEMP: temp, TMPDIR: temp, ...PROGRAMS[host] },
    });
    child.on("message", ({ step, picture, failure }) => {
      if (step) console.log(`gallery: ${step}`);
      if (picture) pictures.push(picture);
      if (failure) {
        failures.push(failure);
        console.error(`gallery: FAIL ${failure.name}: ${failure.message}`);
      }
    });
    child.on("close", (code, signal) => {
      if (code !== 0) console.error(`gallery: the part "${host}" ended with ${code ?? signal}`);
      done(code === 0);
    });
  });

let whole = true;
for (const host of ["played", "real"]) {
  const own = states.filter((state) => state.host === host).map(({ name }) => name);
  if (own.length > 0) whole = (await part(host, own)) && whole;
}

// ---- what is left, and the table --------------------------------------------------------------

rmSync(join(temp, "player"), { recursive: true });
let running = [];
for (let look = 0; look < 20; look++) {
  running = [temp, copy].flatMap((place) => findProcesses(place));
  if (running.length === 0) break;
  await delay(500);
}
const left = [
  ...running.map(({ pid, line }) => `the process ${pid}: ${line.slice(0, 160)}`),
  ...readdirSync(temp).map((name) => `the folder ${name}`),
];
for (const { pid } of running) process.kill(pid, "SIGKILL");
for (const place of [temp, copy]) rmSync(place, { recursive: true, force: true });

const { findingsOf, json, markdown, tableOf } = await import("../tests/gallery/table.mjs");
const { REASONS } = await import("../tests/gallery/reasons.mjs");
const table = tableOf({ states, languages, themes, pictures, failures }, REASONS);
writeFileSync(join(folder, "index.json"), `${JSON.stringify(json(table, run, left), null, 2)}\n`);
writeFileSync(join(folder, "index.md"), `${markdown(table, run, left)}\n`);

for (const what of left) console.error(`gallery: left behind ${what}`);
for (const { name, message } of table.missing)
  console.error(`gallery: not reached: ${name}: ${message.split("\n")[0]}`);
const open = table.rows.filter(({ own, reason }) => own.length > 0 && reason === null).length;
const measured = table.rows.flatMap(findingsOf);
for (const { state, kind, what, detail } of measured)
  console.error(`gallery: ${state}: ${kind}: ${what} ${detail}`);
console.log(
  `gallery: ${pictures.length} pictures in ${relative(root, folder)}, ${open} states without a reason, ${measured.length} findings`,
);
const nothing = [table.missing, left, measured].every((list) => list.length === 0);
const passed = whole && nothing && open === 0;
console.log(`gallery: ${passed ? "PASS" : "FAIL"}`);
process.exit(passed ? 0 : 1);
