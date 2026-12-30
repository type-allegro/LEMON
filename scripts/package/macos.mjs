// The macOS part of a package (docs/desktop.md section 18.5): the app bundle made of Electron.app, as
// Electron's guide "Application Packaging" describes it, and the disk image with it. The plists are
// changed as text, so that they are tested on every system; codesign and hdiutil are on a Mac only.
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { COPYRIGHT, listFiles, manifest, root, run, writeGuides } from "./common.mjs";

export const BUNDLE = "LEMON.app";
/** The program in Contents/MacOS. */
export const PROGRAM = "lemonade-app";
const NAME = manifest.productName;
const IDENTIFIER = "com.type-allegro.lemonade";
const ICON = "lemonade.icns";

const escaped = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** macOS wants numbers alone: 0.1.0 for 0.1.0-beta.0. */
export const numbers = (version) => /^\d+(\.\d+){0,2}/.exec(version)[0];

/** Where the value of a key at the top of a plist stands, with the key before it. */
function placeOf(plist, key) {
  let depth = 0;
  let from = -1;
  for (const tag of plist.matchAll(/<key>([^<]*)<\/key>|<(\/?)(dict|array)(\/?)>/g)) {
    const [whole, name, closes, container, empty] = tag;
    if (container) {
      if (!empty) depth += closes ? -1 : 1;
    } else if (depth === 1) {
      if (from >= 0) return { from, to: tag.index };
      if (name === key) from = tag.index;
    }
    if (from >= 0 && depth === 0) return { from, to: tag.index };
    if (whole === "") break;
  }
  return null;
}

/** The plist with these texts at its top. A key that has no value (null) is taken out. */
export function withKeys(plist, values) {
  let text = plist;
  for (const [key, value] of Object.entries(values)) {
    const place = placeOf(text, key);
    const line = value === null ? "" : `<key>${key}</key>\n\t<string>${escaped(value)}</string>\n`;
    if (place) {
      const rest = text.slice(place.to);
      // What stood between the value and the next key is its indent.
      const indent = /[ \t]*$/.exec(text.slice(place.from, place.to))[0];
      text = text.slice(0, place.from) + (line && line + indent) + rest;
    } else if (value !== null) {
      const end = text.lastIndexOf("</dict>");
      if (end < 0) throw new Error("this is no plist");
      text = text.slice(0, end) + "\t" + line + text.slice(end);
    }
  }
  return text;
}

/** What the Info.plist of the app says instead of what Electron's says. */
export const appKeys = (version = manifest.version) => ({
  CFBundleDisplayName: NAME,
  CFBundleName: NAME,
  CFBundleExecutable: PROGRAM,
  CFBundleIdentifier: IDENTIFIER,
  CFBundleIconFile: ICON,
  CFBundleShortVersionString: numbers(version),
  CFBundleVersion: numbers(version),
  LSApplicationCategoryType: "public.app-category.developer-tools",
  NSHumanReadableCopyright: COPYRIGHT,
  // LEMON uses none of these, so macOS has nothing to ask the person.
  NSAudioCaptureUsageDescription: null,
  NSBluetoothAlwaysUsageDescription: null,
  NSBluetoothPeripheralUsageDescription: null,
  NSCameraUsageDescription: null,
  NSMicrophoneUsageDescription: null,
});

/** The same for a helper: "Electron Helper (GPU)" becomes "LEMON Helper (GPU)". */
export function helperKeys(helper) {
  const kind = /\((\w+)\)$/.exec(helper)?.[1];
  return {
    CFBundleDisplayName: helper,
    CFBundleName: helper,
    CFBundleExecutable: helper,
    CFBundleIdentifier: `${IDENTIFIER}.helper${kind ? "." + kind : ""}`,
  };
}

function changePlist(contents, values) {
  const file = join(contents, "Info.plist");
  writeFileSync(file, withKeys(readFileSync(file, "utf8"), values));
}

/**
 * Makes LEMON.app in `stage` from the folder with Electron.app, and returns the folder where the app,
 * the notices and the build file go.
 */
export function writeBundle(stage, dist, host) {
  const contents = join(stage, BUNDLE, "Contents");
  const resources = join(contents, "Resources");
  mkdirSync(stage, { recursive: true });
  cpSync(join(dist, "Electron.app"), join(stage, BUNDLE), {
    recursive: true,
    // The frameworks have links inside, which must stay what they are.
    verbatimSymlinks: true,
  });
  renameSync(join(contents, "MacOS", "Electron"), join(contents, "MacOS", PROGRAM));
  changePlist(contents, appKeys());
  // Electron finds its helpers by the name of the app.
  const frameworks = join(contents, "Frameworks");
  for (const entry of readdirSync(frameworks)) {
    const old = /^(Electron Helper.*)\.app$/.exec(entry)?.[1];
    if (!old) continue;
    const helper = old.replace("Electron", NAME);
    const folder = join(frameworks, helper + ".app");
    renameSync(join(frameworks, entry), folder);
    renameSync(join(folder, "Contents", "MacOS", old), join(folder, "Contents", "MacOS", helper));
    changePlist(join(folder, "Contents"), helperKeys(helper));
  }
  for (const file of ["default_app.asar", "electron.icns"])
    rmSync(join(resources, file), { force: true });
  cpSync(join(root, "desktop", "icons", ICON), join(resources, ICON));
  for (const file of ["LICENSE", "LICENSES.chromium.html"])
    cpSync(join(dist, file), join(resources, file));
  mkdirSync(join(resources, "bin"));
  cpSync(host, join(resources, "bin", "lemonade-host"));
  return resources;
}

const quoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;
/** "-" signs without a certificate: Apple's processors start no program without a signature. */
const sign = (path, more = "") =>
  run(`codesign --force ${more}--timestamp=none --sign - ${quoted(path)}`);

/** Signs what lies in the bundle. The list of its files is made after this. */
export function signParts(stage) {
  const contents = join(stage, BUNDLE, "Contents");
  run(`xattr -cr ${quoted(join(stage, BUNDLE))}`);
  for (const entry of readdirSync(join(contents, "Frameworks")).sort())
    sign(join(contents, "Frameworks", entry), "--deep ");
  sign(join(contents, "Resources", "bin", "lemonade-host"));
}

/** Files that signing the bundle itself writes: the list in the bundle cannot name them. */
const SIGNED_LAST = [
  `${BUNDLE}/Contents/MacOS/${PROGRAM}`,
  `${BUNDLE}/Contents/_CodeSignature/CodeResources`,
];
export const signedLast = (file) => SIGNED_LAST.includes(file);

/** Signs the bundle and writes the image, with a link to the folder of the apps beside LEMON. */
export function writeImage(file, stage, time) {
  sign(join(stage, BUNDLE));
  run(`codesign --verify --deep --strict ${quoted(join(stage, BUNDLE))}`);
  writeGuides(stage);
  symlinkSync("/Applications", join(stage, "Applications"));
  for (const path of listFiles(stage)) utimesSync(path, time, time);
  rmSync(file, { force: true });
  run(
    `hdiutil create -volname ${NAME} -srcfolder ${quoted(stage)} -fs HFS+ -format UDZO -ov ${quoted(file)}`,
  );
}
