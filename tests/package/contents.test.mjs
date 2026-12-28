// What is in the packages that scripts/package.mjs built (docs/desktop.md section 18.1).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { installGuides, listFiles } from "../../scripts/package/common.mjs";
import { TYPE, readResources, readVersion } from "../../scripts/package/pe.mjs";
import { LINUX, WINDOWS, built, manifest, root, run, sha256 } from "./support.mjs";

/** The crates that a program of this system is made of, as cargo says it. */
function crates(name, triple) {
  const args = ["tree", "--locked", "--offline", "-p", name, "--target", triple, "-e", "normal"];
  const PATH = join(homedir(), ".cargo", "bin") + ":" + process.env.PATH;
  const done = run("cargo", [...args, "--prefix", "none", "-f", "{p}"], {
    cwd: root,
    env: { ...process.env, PATH },
  });
  assert.equal(done.code, 0, done.all);
  const lines = done.out.split("\n").map((line) => /^(\S+) v(\S+)(.*)$/.exec(line));
  // Those with a path are of this repository.
  return lines
    .filter((line) => line && !line[3].includes(root))
    .map((line) => `${line[1]} ${line[2]}`);
}

const SYSTEMS = [
  {
    name: "linux-x64",
    how: LINUX,
    file: "linux-x64.tar.gz",
    suffix: "",
    programs: ["lemonade-host"],
    triple: "x86_64-unknown-linux-gnu",
    more: ["lemonade-bin", "install.sh", "uninstall.sh"],
  },
  {
    name: "windows-x64",
    how: WINDOWS,
    file: "windows-x64-setup.exe",
    suffix: ".exe",
    programs: ["lemonade-host", "lemonade-setup"],
    triple: "x86_64-pc-windows-gnu",
    more: [],
  },
];

for (const { name, how, file, suffix, more } of SYSTEMS)
  test(`the package for ${name} holds what it says`, () => {
    const stage = built(name, how);
    const names = listFiles(stage).map((path) => relative(stage, path));
    for (const needed of [
      "lemonade-app" + suffix,
      "resources/bin/lemonade-host" + suffix,
      "resources/app/package.json",
      "resources/app/dist/app/desktop/main.js",
      "resources/app/dist/ui/index.html",
      "resources/app/texts/skill.md",
      "resources/app/desktop/icons/256.png",
      "INSTALL.md",
      "INSTALL.ko.md",
      "LICENSE",
      "LICENSES.chromium.html",
      "THIRD-PARTY-NOTICES.txt",
      "lemonade-build.json",
      ...more,
    ])
      assert.ok(names.includes(needed), needed);
    const wrong = /\.(test|e2e)\.|\.tsx?$|\.map$|node_modules|default_app|(^|\/)electron(\.exe)?$/;
    assert.deepEqual(
      names.filter((path) => wrong.test(path)),
      [],
    );

    const about = JSON.parse(readFileSync(join(stage, "lemonade-build.json"), "utf8"));
    assert.equal(about.version, manifest.version);
    assert.match(about.commit, /^[0-9a-f]{40}$/);
    const listed = names.filter((path) => path !== "lemonade-build.json").sort();
    assert.deepEqual(Object.keys(about.sha256).sort(), listed);
    assert.equal(about.files, listed.length);
    for (const [path, digest] of Object.entries(about.sha256))
      assert.equal(sha256(join(stage, path)), digest, path);
    for (const [guide, text] of Object.entries(installGuides())) {
      assert.equal(readFileSync(join(stage, guide), "utf8"), text);
      assert.doesNotMatch(text, /npm|cargo|by hand/, "how it is built is not for who installs it");
    }

    const archive = built(file, how);
    assert.equal(
      readFileSync(archive + ".sha256", "utf8"),
      `${sha256(archive)}  ${basename(archive)}\n`,
    );
  });

for (const { name, how, suffix, programs, triple } of SYSTEMS)
  test(`the notices of ${name} name exactly what is in it`, () => {
    const stage = built(name, how);
    const text = readFileSync(join(stage, "THIRD-PARTY-NOTICES.txt"), "utf8");
    const named = [...text.matchAll(/^\[crate\] (.+)$/gm)].map(([, crate]) => crate).sort();
    const linked = [...new Set(programs.flatMap((program) => crates(program, triple)))].sort();
    assert.deepEqual(named, linked);
    for (const font of readdirSync(join(stage, "resources/app/dist/ui/assets")))
      if (/-OFL-.*\.txt$/.test(font))
        assert.ok(text.includes(`[font] ${font.split("-OFL")[0]}`), font);
    // What the compiler of this system puts into every program, and nothing of the other one.
    assert.equal(text.includes("mingw-w64"), suffix === ".exe");
  });

test("no path of this computer is in a program", () => {
  for (const { name, how, suffix } of SYSTEMS) {
    const stage = built(name, how);
    const host = readFileSync(join(stage, "resources/bin/lemonade-host" + suffix));
    for (const path of [homedir(), root])
      assert.equal(host.indexOf(path), -1, `${path} in ${name}`);
  }
  const setup = readFileSync(built("windows-x64-setup.exe", WINDOWS)).subarray(0, 2e6);
  for (const path of [homedir(), root]) assert.equal(setup.indexOf(path), -1);
});

test("the programs of the Windows package carry LEMON's name and version, and its icon where a person opens them", () => {
  const stage = built("windows-x64", WINDOWS);
  const icon = readFileSync(join(root, "desktop/icons/256.png"));
  // The program lies before the archive: its own length is that of its sections.
  const setup = readFileSync(built("windows-x64-setup.exe", WINDOWS));
  const program = setup.subarray(0, setup.length - endingLength(setup));
  for (const [what, bytes, description] of [
    ["window", readFileSync(join(stage, "lemonade-app.exe")), "LEMON"],
    [
      "host",
      readFileSync(join(stage, "resources/bin/lemonade-host.exe")),
      "LEMON background program",
    ],
    ["setup", program, "LEMON Setup"],
  ]) {
    const resources = readResources(bytes);
    const { texts } = readVersion(resources.find(({ type }) => type === TYPE.version).data);
    assert.equal(texts.FileDescription, description, what);
    assert.equal(texts.ProductName, "LEMON", what);
    assert.equal(texts.CompanyName, "TYPE-ALLEGRO", what);
    assert.equal(texts.ProductVersion, manifest.version, what);
    const icons = resources.filter(({ type }) => type === TYPE.icon);
    // Every hook starts the host, and with an icon each start takes 4 to 7 ms longer.
    if (what === "host") assert.equal(icons.length, 0, what);
    else
      assert.ok(
        icons.some(({ data }) => icon.equals(data)),
        what,
      );
  }
});

test("the programs built here for Windows have the time of the commit, not of the linker", () => {
  const stage = built("windows-x64", WINDOWS);
  const { commit } = JSON.parse(readFileSync(join(stage, "lemonade-build.json"), "utf8"));
  const time = Number(run("git", ["log", "-1", "--format=%ct", commit], { cwd: root }).out);
  for (const path of [
    join(stage, "resources/bin/lemonade-host.exe"),
    built("windows-x64-setup.exe", WINDOWS),
  ]) {
    const bytes = readFileSync(path);
    assert.equal(bytes.readUInt32LE(bytes.readUInt32LE(0x3c) + 8), time, path);
  }
});

/** How much is behind the program: the archive, the line about it, its length and the mark. */
function endingLength(setup) {
  assert.equal(setup.toString("latin1", setup.length - 8), "LEMONPKG");
  const line = setup.readUInt32LE(setup.length - 12);
  const about = JSON.parse(setup.toString("utf8", setup.length - 12 - line, setup.length - 12));
  return about.length + line + 12;
}

test("the programs for Linux need no newer glibc than docs/install.md says", () => {
  const stage = built("linux-x64", LINUX);
  const [, said] = /glibc ([\d.]+) or later/.exec(
    readFileSync(join(root, "docs/install.md"), "utf8"),
  );
  for (const program of ["lemonade-bin", "resources/bin/lemonade-host"]) {
    const symbols = run("objdump", ["-T", join(stage, program)]).out.split("\n");
    // A weak one may be missing.
    const needed = symbols.filter((line) => !/ w +D/.test(line)).join("\n");
    const minors = [...needed.matchAll(/GLIBC_2\.(\d+)/g)].map(([, minor]) => Number(minor));
    assert.ok(minors.length > 0);
    assert.ok(
      Math.max(...minors) <= Number(said.split(".")[1]),
      `${program}: 2.${Math.max(...minors)}`,
    );
  }
});

test("the packages have the size of a program with Electron, not more", () => {
  for (const [file, how, most] of [
    ["linux-x64.tar.gz", LINUX, 160e6],
    ["windows-x64-setup.exe", WINDOWS, 200e6],
  ]) {
    const { size } = statSync(built(file, how));
    assert.ok(size > 100e6 && size < most, `${file} has ${size} bytes`);
  }
});
