// The package for macOS that scripts/package.mjs built on this Mac (docs/desktop.md section 18.5):
// what the folder and the disk image hold, and how the app is signed. macos.window.test.mjs opens it.
import assert from "node:assert/strict";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { installGuides, listFiles } from "../../scripts/package/common.mjs";
import { BUNDLE, PROGRAM, appKeys, signedLast } from "../../scripts/package/macos.mjs";
import {
  MAC,
  MACOS,
  ONLY_A_MAC,
  attach,
  built,
  crates,
  makeBox,
  manifest,
  root,
  run,
  sha256,
  tree,
} from "./support.mjs";

/** How the tools of the system call this processor. */
const MACHINE = { arm64: "arm64", x64: "x86_64" }[process.arch];
const TRIPLE = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" }[process.arch];
const CONTENTS = join(BUNDLE, "Contents");
const RESOURCES = join(CONTENTS, "Resources");
const BUILD_FILE = join(RESOURCES, "lemonade-build.json");
const GUIDES = Object.keys(installGuides());

test("the package holds what it says", ONLY_A_MAC, () => {
  const stage = built(MAC.folder, MACOS);
  const names = listFiles(stage).map((path) => relative(stage, path));
  for (const needed of [
    join(CONTENTS, "Info.plist"),
    join(CONTENTS, "MacOS", PROGRAM),
    join(RESOURCES, "lemonade.icns"),
    join(RESOURCES, "bin", "lemonade-host"),
    join(RESOURCES, "app", "package.json"),
    join(RESOURCES, "app", "dist/app/desktop/main.js"),
    join(RESOURCES, "app", "dist/ui/index.html"),
    join(RESOURCES, "app", "texts/skill.md"),
    join(RESOURCES, "app", "desktop/icons/256.png"),
    join(RESOURCES, "LICENSE"),
    join(RESOURCES, "LICENSES.chromium.html"),
    join(RESOURCES, "THIRD-PARTY-NOTICES.txt"),
    BUILD_FILE,
    ...GUIDES.map((guide) => join(RESOURCES, guide)),
    ...GUIDES,
  ])
    assert.ok(names.includes(needed), needed);
  const wrong =
    /\.(test|e2e)\.|\.tsx?$|\.map$|node_modules|default_app|electron\.icns$|(^|\/)Electron( Helper[^/]*)?$/;
  assert.deepEqual(
    names.filter((path) => wrong.test(path)),
    [],
  );

  const about = JSON.parse(readFileSync(join(stage, BUILD_FILE), "utf8"));
  assert.equal(about.version, manifest.version);
  assert.match(about.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([about.os, about.arch, about.start], ["macos", process.arch, BUNDLE]);
  // The list cannot name itself, what the last signature writes, and the guides beside the app.
  const later = (path) => path === BUILD_FILE || signedLast(path) || GUIDES.includes(path);
  const listed = names.filter((path) => !later(path)).sort();
  assert.deepEqual(Object.keys(about.sha256).sort(), listed);
  assert.equal(about.files, listed.length);
  for (const [path, digest] of Object.entries(about.sha256))
    assert.equal(sha256(join(stage, path)), digest, path);
  for (const [guide, text] of Object.entries(installGuides())) {
    assert.equal(readFileSync(join(stage, guide), "utf8"), text);
    assert.equal(readFileSync(join(stage, RESOURCES, guide), "utf8"), text);
    assert.doesNotMatch(text, /npm|cargo|by hand/, "how it is built is not for who installs it");
  }

  const image = built(MAC.image, MACOS);
  assert.equal(readFileSync(image + ".sha256", "utf8"), `${sha256(image)}  ${basename(image)}\n`);
});

test("the notices name exactly what is in it", ONLY_A_MAC, () => {
  const stage = built(MAC.folder, MACOS);
  const text = readFileSync(join(stage, RESOURCES, "THIRD-PARTY-NOTICES.txt"), "utf8");
  const named = [...text.matchAll(/^\[crate\] (.+)$/gm)].map(([, crate]) => crate).sort();
  assert.deepEqual(named, [...new Set(crates("lemonade-host", TRIPLE))].sort());
  for (const font of readdirSync(join(stage, RESOURCES, "app/dist/ui/assets")))
    if (/-OFL-.*\.txt$/.test(font))
      assert.ok(text.includes(`[font] ${font.split("-OFL")[0]}`), font);
  assert.ok(!text.includes("mingw-w64"), "that is in the programs for Windows alone");
});

test("no path of this computer is in the host", ONLY_A_MAC, () => {
  const host = readFileSync(join(built(MAC.folder, MACOS), RESOURCES, "bin", "lemonade-host"));
  for (const path of [homedir(), root]) assert.equal(host.indexOf(path), -1, path);
});

test("the app is signed without a certificate and says LEMON about itself", ONLY_A_MAC, () => {
  const app = join(built(MAC.folder, MACOS), BUNDLE);
  const checked = run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  assert.equal(checked.code, 0, checked.all);
  assert.match(checked.all, /satisfies its Designated Requirement/);
  const keys = appKeys();
  const signature = run("codesign", ["--display", "--verbose=2", app]).all;
  assert.match(signature, new RegExp(`^Identifier=${keys.CFBundleIdentifier}$`, "m"));
  assert.match(signature, /^Signature=adhoc$/m);

  const plist = run("plutil", ["-convert", "json", "-o", "-", join(app, "Contents", "Info.plist")]);
  assert.equal(plist.code, 0, plist.all);
  const says = JSON.parse(plist.out);
  for (const [key, value] of Object.entries(keys)) assert.equal(says[key] ?? null, value, key);

  // Every program in it is for the processor that the name of the package says.
  const frameworks = join(app, "Contents", "Frameworks");
  const helpers = readdirSync(frameworks).filter((name) => name.endsWith(".app"));
  assert.ok(helpers.includes("LEMON Helper.app"), helpers.join(", "));
  for (const program of [
    join(app, "Contents", "MacOS", PROGRAM),
    join(app, "Contents", "Resources", "bin", "lemonade-host"),
    ...helpers.map((name) => join(frameworks, name, "Contents", "MacOS", name.slice(0, -4))),
  ]) {
    const said = run("file", ["-b", program]).out;
    assert.match(said, new RegExp(`^Mach-O 64-bit executable ${MACHINE}\\b`), program);
  }
});

test(
  "the disk image holds the app, a link to the apps of the Mac and the guides",
  ONLY_A_MAC,
  (t) => {
    const stage = built(MAC.folder, MACOS);
    const box = makeBox(t);
    const at = join(box.folder, "image");
    attach(t, built(MAC.image, MACOS), at);
    const shown = readdirSync(at).filter((name) => !name.startsWith("."));
    assert.deepEqual(shown.sort(), ["Applications", ...GUIDES, BUNDLE].sort());
    assert.ok(lstatSync(join(at, "Applications")).isSymbolicLink());
    assert.equal(readlinkSync(join(at, "Applications")), "/Applications");
    assert.match(run("diskutil", ["info", at]).out, /^\s*Volume Name:\s+LEMON$/m);
    // The app in the image is the one of the folder, file for file.
    assert.deepEqual(tree(join(at, BUNDLE)), tree(join(stage, BUNDLE)));
    for (const guide of GUIDES)
      assert.equal(readFileSync(join(at, guide), "utf8"), readFileSync(join(stage, guide), "utf8"));
  },
);
