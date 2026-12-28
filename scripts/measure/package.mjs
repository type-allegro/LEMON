// The package that is measured (docs/desktop.md section 18.1): the unpacked folder that is given out.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUNDLE, PROGRAM } from "../package/macos.mjs";
import { repo } from "./env.mjs";

const SYSTEMS = { win32: "windows", linux: "linux", darwin: "macos" };
const HOW =
  "node scripts/package.mjs makes a package of this checkout in out/. " +
  "An archive that was given out has to be unpacked first; --package names its folder.";

export class NoPackage extends Error {
  constructor(why) {
    super(why + "\n" + HOW);
  }
}

/** Where the package of this checkout is. */
export function usualPlace() {
  const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  return join(
    repo,
    "out",
    "lemonade-" + version + "-" + SYSTEMS[process.platform] + "-" + process.arch,
  );
}

/**
 * Reads what a package says of itself. Throws `NoPackage` for a debug build and for none. With
 * `debug` a debug build passes, for the tests of the measurement.
 */
export function openPackage(folder = usualPlace(), { debug = false } = {}) {
  const place = resolve(folder);
  const mac = join(place, BUNDLE, "Contents", "Resources");
  const resources = existsSync(mac) ? mac : join(place, "resources");
  const file = join(existsSync(mac) ? mac : place, "lemonade-build.json");
  if (!existsSync(file)) throw new NoPackage("There is no package in " + place + ".");
  const { sha256, ...about } = JSON.parse(readFileSync(file, "utf8"));
  if (about.hostBuild !== "release" && !debug)
    throw new NoPackage("The package in " + place + " is a debug build. Its times say nothing.");
  if (about.os !== SYSTEMS[process.platform])
    throw new NoPackage("The package in " + place + " is for " + about.os + ".");
  const host = join(
    resources,
    "bin",
    "lemonade-host" + (process.platform === "win32" ? ".exe" : ""),
  );
  const program =
    process.platform === "darwin"
      ? join(place, BUNDLE, "Contents", "MacOS", PROGRAM)
      : join(place, about.start);
  for (const needed of [host, program])
    if (!existsSync(needed)) throw new NoPackage(needed + " is missing.");
  return { place, host, program, about };
}
