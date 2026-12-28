#!/usr/bin/env node
// Electron for the system a package is built for.
//   node scripts/package/electron.mjs fetch windows-x64
// For this system it is the one in node_modules. For Windows on another system it is the zip of
// Electron's release that @electron/get keeps in its cache; packaging never downloads it, the
// command above does. Both are checked against the checksums of the package `electron`.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, root, sha256 } from "./common.mjs";

const folder = join(root, "node_modules", "electron");
export const electronVersion = () =>
  JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version;
const checksums = () => JSON.parse(readFileSync(join(folder, "checksums.json"), "utf8"));

/** Where @electron/get keeps what it downloaded. */
function cacheFolder({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  if (env.electron_config_cache) return env.electron_config_cache;
  if (platform === "darwin") return join(home, "Library", "Caches", "electron");
  if (platform === "win32")
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "electron", "Cache");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "electron");
}

/** The zip of Electron for 64-bit Windows, or a sentence that says what to do. */
export function windowsZip(cache = cacheFolder()) {
  const name = `electron-v${electronVersion()}-win32-x64.zip`;
  const found = existsSync(cache)
    ? readdirSync(cache, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name === name)
        .map((entry) => join(entry.parentPath, entry.name))
    : [];
  const fetch = "Run: node scripts/package/electron.mjs fetch windows-x64";
  if (!found.length) return { problem: `${name} is not in the cache of Electron. ${fetch}` };
  const wanted = checksums()[name];
  const zip = found.find((file) => sha256(file) === wanted);
  if (!zip)
    return { problem: `${found[0]} is not the file that Electron published. Delete it. ${fetch}` };
  return { zip };
}

/** Electron of this system, as `npm exec -- install-electron` put it into node_modules. */
export function ownElectron(program) {
  const dist = join(folder, "dist");
  if (!existsSync(join(dist, program)))
    fail("Electron is not installed. Run: npm exec -- install-electron");
  return dist;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "fetch" || process.argv[3] !== "windows-x64")
    fail("Use: node scripts/package/electron.mjs fetch windows-x64");
  const { downloadArtifact } = await import("@electron/get");
  const zip = await downloadArtifact({
    version: electronVersion(),
    artifactName: "electron",
    platform: "win32",
    arch: "x64",
    cacheRoot: process.env.electron_config_cache,
    checksums: checksums(),
  });
  console.log(zip);
}
