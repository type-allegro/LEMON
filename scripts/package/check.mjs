#!/usr/bin/env node
// Builds the packages that this computer can build and tries them (docs/desktop.md chapter 18).
//   node scripts/package/check.mjs
// On Linux that is the package for Linux, and the one for Windows where the tools for it are
// installed. A line says which are not. On a Mac it is the package of that Mac, and its window
// appears on the screen.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { root, run, text } from "./common.mjs";
import { windowsZip } from "./electron.mjs";

const onPath = (name) =>
  (process.env.PATH ?? "").split(delimiter).some((folder) => {
    try {
      accessSync(join(folder, name), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

/** What is not installed of all that the package for Windows needs here. */
function missing() {
  const triple = "x86_64-pc-windows-gnu";
  const library = text(`rustc --print target-libdir --target ${triple}`);
  const needed = [
    [library !== "" && existsSync(library), `Rust for ${triple} (rustup target add ${triple})`],
    [onPath("x86_64-w64-mingw32-gcc"), "mingw-w64"],
    [onPath("wine"), "wine"],
    [onPath("xvfb-run"), "xvfb-run"],
  ];
  const { problem } = windowsZip();
  return [
    ...needed.filter(([there]) => !there).map(([, what]) => what),
    ...(problem ? [problem] : []),
  ];
}

const folder = join("tests", "package");
let files = readdirSync(join(root, folder)).filter((name) => name.endsWith(".test.mjs"));
run("node scripts/package.mjs");
if (process.platform === "linux") {
  const lacking = missing();
  if (lacking.length) {
    console.log("package check: the package for Windows is not built and not tried. Missing:");
    for (const what of lacking) console.log("  " + what);
    // These look into both packages, or need a program for Windows.
    files = files.filter((name) => /^(linux|window)\./.test(name));
  } else run("node scripts/package.mjs --target windows-x64");
} else if (process.platform === "darwin") {
  // The others look into the packages for Linux and for Windows.
  files = files.filter((name) => name.startsWith("macos."));
} else {
  console.log(
    "package check: the tests of the packages run on Linux and on a Mac. docs/install.md has",
  );
  console.log("the steps to try this one by hand.");
  files = [];
}
if (files.length) {
  const paths = files.map((name) => join(folder, name));
  const done = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...paths], {
    cwd: root,
    stdio: "inherit",
  });
  process.exitCode = done.status ?? 1;
}
