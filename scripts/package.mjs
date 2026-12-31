#!/usr/bin/env node
// Builds the package of LEMON for one system (docs/desktop.md chapter 18).
//   node scripts/package.mjs                        for this system
//   node scripts/package.mjs --target windows-x64   on Linux, for Windows
//   node scripts/package.mjs --debug                with the debug host (faster, for checks only)
// Result: out/lemonade-<version>-<system>-<arch>/ and the file made of it with a .sha256 beside it:
//   linux    .tar.gz with install.sh
//   windows  -setup.exe
//   macos    .dmg
// The lock files fix npm packages, crates and Electron. Crates that this computer does not have yet
// are fetched as Cargo.lock names them, and nothing else is downloaded. Two builds of one commit
// are the same: files have the time of the commit, and no path of this computer is in them.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import {
  fail,
  finish,
  manifest,
  root,
  run,
  text,
  writeApp,
  writeBuildFile,
  writeTexts,
} from "./package/common.mjs";
import { electronVersion, ownElectron, windowsZip } from "./package/electron.mjs";
import { writeTarGz } from "./package/tar.mjs";
import { NoticesError, thirdPartyNotices } from "./notices.mjs";

const SYSTEMS = { win32: "windows", linux: "linux", darwin: "macos" };
/** What Rust calls the systems that a package can be built for from another one. */
const TRIPLES = { "windows-x64": "x86_64-pc-windows-gnu" };

const args = process.argv.slice(2);
const debug = args.includes("--debug");
const own = `${SYSTEMS[process.platform] ?? process.platform}-${process.arch}`;
const at = args.indexOf("--target");
const target = at < 0 ? own : args[at + 1];
const known = args.filter((arg, i) => arg !== "--debug" && (at < 0 || (i !== at && i !== at + 1)));
if (known.length) fail("Use: node scripts/package.mjs [--target linux-x64|windows-x64] [--debug]");
if (target !== own && !(process.platform === "linux" && TRIPLES[target]))
  fail(`A package for ${target} is not built on ${own}`);
const [system, arch] = target.split("-");
const triple = target === own ? null : TRIPLES[target];
const suffix = system === "windows" ? ".exe" : "";

for (const crate of ["host", "setup"]) {
  const version = /^version = "(.*)"$/m.exec(readFileSync(join(root, crate, "Cargo.toml"), "utf8"));
  if (version?.[1] !== manifest.version)
    fail(`${crate}/Cargo.toml has the version ${version?.[1]}, package.json ${manifest.version}`);
}

const name = `lemonade-${manifest.version}-${target}`;
const out = join(root, "out");
const stage = join(out, name);
const commit = text("git rev-parse HEAD");
const time = Number(text("git log -1 --format=%ct"));
if (!commit || !time) fail("This is no git checkout: the package names its commit");

// ---- the programs ------------------------------------------------------------------------------

/** Paths of this computer that the compiler would write into the programs, and what stands there. */
function withoutPaths() {
  const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");
  const names = [
    [join(cargoHome, "registry", "src"), "crates"],
    [root, "lemonade"],
  ];
  const flags = names.map(([path, name]) => `--remap-path-prefix=${path}=${name}`);
  return { CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") };
}

/** Builds a program of this repository and says where it is. */
function build(crate) {
  const release = debug ? "" : " --release";
  const forTarget = triple ? ` --target ${triple}` : "";
  run(`cargo build --locked${release} -p ${crate}${forTarget}`, {
    // The debug programs are those of the tests, which cargo would build anew with other flags.
    env: debug ? {} : withoutPaths(),
  });
  const folder = join(root, "target", ...(triple ? [triple] : []), debug ? "debug" : "release");
  return join(folder, crate + suffix);
}

// The notices read what cargo knows of every crate in the lock file, also of those that the setup
// program for Windows alone is made of. Building the host fetches only its own.
run("cargo fetch --locked");
const host = build("lemonade-host");
rmSync(join(root, "dist"), { recursive: true, force: true });
run("npx vite build");
run("npx tsc -p desktop");
for (const needed of [
  host,
  join(root, "dist/ui/index.html"),
  join(root, "dist/app/desktop/main.js"),
])
  if (!existsSync(needed)) fail("missing build output " + relative(root, needed));

function notices() {
  try {
    return thirdPartyNotices(root, { system, triple });
  } catch (error) {
    if (!(error instanceof NoticesError)) throw error;
    return fail("THIRD-PARTY-NOTICES.txt: " + error.message);
  }
}

/** What lemonade-build.json says beside the list of files. */
const about = (start) => ({
  name,
  version: manifest.version,
  commit,
  modified: text("git status --porcelain") !== "",
  os: system,
  arch,
  electron: electronVersion(),
  hostBuild: debug ? "debug" : "release",
  start,
});

// ---- the folder and the file made of it --------------------------------------------------------

rmSync(stage, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** Linux and Windows: Electron's own folder with the app in it. */
function putApp(electronProgram, program) {
  renameSync(join(stage, electronProgram), join(stage, program));
  rmSync(join(stage, "resources", "default_app.asar"), { force: true });
  writeApp(join(stage, "resources", "app"));
  mkdirSync(join(stage, "resources", "bin"));
  cpSync(host, join(stage, "resources", "bin", "lemonade-host" + suffix));
}

async function packLinux() {
  cpSync(ownElectron("electron"), stage, { recursive: true, verbatimSymlinks: true });
  putApp("electron", "lemonade-bin");
  for (const script of ["lemonade-app", "install.sh", "uninstall.sh"])
    cpSync(join(root, "scripts", "package", "linux", script), join(stage, script));
  writeTexts(stage, notices());
  writeBuildFile(stage, stage, about("lemonade-app"));
  const file = join(out, name + ".tar.gz");
  await writeTarGz(file, stage, { time, quick: debug });
  return file;
}

async function packWindows() {
  const { brandPrograms, writeSetup } = await import("./package/windows.mjs");
  const setup = build("lemonade-setup");
  if (triple) {
    const { zip, problem } = windowsZip();
    if (problem) fail(problem);
    const { extract } = await import("@electron-internal/extract-zip");
    await extract(zip, { dir: stage });
  } else cpSync(ownElectron("electron.exe"), stage, { recursive: true });
  putApp("electron.exe", "lemonade-app.exe");
  brandPrograms(stage, time);
  writeTexts(stage, notices());
  writeBuildFile(stage, stage, about("lemonade-app.exe"));
  const file = join(out, name + "-setup.exe");
  await writeSetup(file, setup, stage, { time, quick: debug });
  return file;
}

async function packMac() {
  const mac = await import("./package/macos.mjs");
  const resources = mac.writeBundle(stage, ownElectron("Electron.app"), host);
  writeApp(join(resources, "app"));
  writeTexts(resources, notices());
  mac.signParts(stage);
  writeBuildFile(resources, stage, about(mac.BUNDLE), mac.signedLast);
  const file = join(out, name + ".dmg");
  mac.writeImage(file, stage, time);
  return file;
}

const pack = { linux: packLinux, windows: packWindows, macos: packMac }[system];
if (!pack) fail("There is no package for " + target);
finish(await pack(), commit);
