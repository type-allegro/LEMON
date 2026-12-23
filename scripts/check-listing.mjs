#!/usr/bin/env node
// Checks the listing of the LEMON extension for the Visual Studio Marketplace and Open VSX
// (docs/extension.md section 24.2, checks L5 and L6). No network.
//   node scripts/check-listing.mjs                 L5 on the packed VSIX, then the L6 self-test
//   node scripts/check-listing.mjs --vsix <file>   check this VSIX (default: the one of this machine's
//                                                  target in out/; it is packed when it is missing)
//   node scripts/check-listing.mjs --self-test     L6 only
//   node scripts/check-listing.mjs --strict        a README screenshot that is missing fails the run
// L5: every rule of section 24.2 passes except the three facts that are the person's, the license, the
//     publisher account and the repository address. They are reported as BLOCKED, each with what the
//     person decides and where the work goes on (section 20.3), and keep B26 BLOCKED; nothing else may.
// L6: manifests with an SVG icon, a missing README image, a bad category (and the other rules) are
//     each refused with their sentence.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { directCargoDependencies, localPaths } from "./notices.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The categories the Visual Studio Marketplace accepts. */
export const CATEGORIES = [
  "AI",
  "Azure",
  "Chat",
  "Data Science",
  "Debuggers",
  "Extension Packs",
  "Education",
  "Formatters",
  "Keymaps",
  "Language Packs",
  "Linters",
  "Machine Learning",
  "Notebooks",
  "Other",
  "Programming Languages",
  "SCM Providers",
  "Snippets",
  "Testing",
  "Themes",
  "Visualization",
];
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const TARGETS = [
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
];
/** The publisher until the person names their account, and the license until the person chooses. */
export const PLACEHOLDER_PUBLISHER = "lemon-dev";
export const MAX_VSIX_BYTES = 100 * 1024 * 1024;

// ---- a VSIX is a zip file -------------------------------------------------------------------
/** The entries of a zip file: a Map from the entry name to { size, mode, read() }. No zip64. */
export function readZip(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip file: no end of central directory");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error("damaged zip central directory");
    const madeBy = buffer.readUInt16LE(at + 4) >>> 8;
    const method = buffer.readUInt16LE(at + 10);
    const packed = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const mode = madeBy === 3 ? buffer.readUInt32LE(at + 38) >>> 16 : null;
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    if (packed === 0xffffffff || size === 0xffffffff) throw new Error("zip64 is not supported");
    entries.set(name, {
      size,
      /** The Unix permission bits the entry was packed with, or null (a zip made on Windows). */
      mode,
      read() {
        if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error("damaged zip entry " + name);
        const start =
          local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
        const raw = buffer.subarray(start, start + packed);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw);
        throw new Error("zip method " + method + " of " + name);
      },
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** A VSIX as the checks see it: { manifest, files: Map<name, { size, read() }>, sizeBytes, platform }. */
export function openVsix(file) {
  const bytes = readFileSync(file);
  const files = readZip(bytes);
  const manifestFile = files.get("extension/package.json");
  if (!manifestFile) throw new Error("the VSIX has no extension/package.json");
  const vsixmanifest = files.get("extension.vsixmanifest")?.read().toString("utf8") ?? "";
  const platform = /<Identity\b[^>]*\bTargetPlatform="([^"]*)"/.exec(vsixmanifest)?.[1] ?? null;
  return {
    manifest: JSON.parse(manifestFile.read().toString("utf8")),
    files,
    sizeBytes: bytes.length,
    platform,
    hasVsixManifest: vsixmanifest !== "",
  };
}

// ---- the rules ------------------------------------------------------------------------------
/** Width and height of a PNG, or null when the bytes are not a PNG. */
export function pngSize(bytes) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature)) return null;
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The image references of a Markdown text: Markdown images and <img src>. */
export function imagesOf(markdown) {
  const found = [];
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g))
    found.push(m[1]);
  for (const m of markdown.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) found.push(m[1]);
  return found;
}

const isSvg = (reference) => /\.svg(?:[?#].*)?$/i.test(reference);

/** The address in a repository or bugs field: a string, or the url of an object. */
const addressOf = (field) => (typeof field === "string" ? field : field?.url);

/**
 * Where the README's relative links and images lead once `repository` names the person's repository:
 * { content, images }, or null for a repository that is on neither GitHub nor GitLab. The extension
 * lies in a folder of the repository, which vsce does not know by itself: its own guess would leave
 * the folder out and every image would be missing.
 */
export function readmeBases(manifest) {
  const found = /^(?:git\+)?https:\/\/(github|gitlab)\.com\/(.+?)(?:\.git)?\/?$/.exec(
    addressOf(manifest.repository) ?? "",
  );
  if (!found) return null;
  const home = "https://" + found[1] + ".com/" + found[2] + (found[1] === "gitlab" ? "/-" : "");
  const folder = "/HEAD/" + (manifest.repository.directory ?? "extension");
  return { content: home + "/blob" + folder, images: home + "/raw" + folder };
}

/** What a VSIX holds of others, by the file that holds it, and the names its notices must give. */
const NOTICES = [
  [/^extension\/media\/webview\.js$/, () => ["[npm] react", "[npm] react-dom"]],
  [/^extension\/media\/codicons\/codicon\.ttf$/, () => ["[npm] @vscode/codicons"]],
  [
    /^extension\/bin\/[^/]+\/lemon-host(\.exe)?$/,
    (platform) =>
      directCargoDependencies(root, String(platform).split("-")[0]).map((n) => "[crate] " + n),
  ],
];

/**
 * Runs every rule of section 24.2 on a VSIX model. Returns { rules, ... } where each rule is
 * { id, status: "PASS" | "FAIL" | "BLOCKED" | "NOTE", message }.
 */
export function checkListing(vsix) {
  const rules = [];
  const add = (id, status, message) => rules.push({ id, status, message });
  const need = (id, ok, passed, failed) => add(id, ok ? "PASS" : "FAIL", ok ? passed : failed);
  const { manifest, files } = vsix;
  // vsce stores README.md and CHANGELOG.md in lower case (extension/readme.md): look names up so.
  const lower = new Map([...files].map(([name, value]) => [name.toLowerCase(), value]));
  const at = (path) => lower.get(("extension/" + path.replace(/^\.?\//, "")).toLowerCase());

  need(
    "name",
    typeof manifest.name === "string" && NAME.test(manifest.name),
    "name " + manifest.name + " is lowercase letters, digits and hyphens.",
    "The name " + JSON.stringify(manifest.name) + " must match ^[a-z0-9][a-z0-9-]*$.",
  );
  need(
    "publisher",
    typeof manifest.publisher === "string" && NAME.test(manifest.publisher),
    "publisher " + manifest.publisher + " is lowercase letters, digits and hyphens.",
    "The publisher " + JSON.stringify(manifest.publisher) + " must match ^[a-z0-9][a-z0-9-]*$.",
  );
  need(
    "version",
    typeof manifest.version === "string" && SEMVER.test(manifest.version),
    "version " + manifest.version + " is SemVer.",
    "The version " + JSON.stringify(manifest.version) + " is not SemVer.",
  );
  need(
    "engines.vscode",
    typeof manifest.engines?.vscode === "string" && manifest.engines.vscode.length > 0,
    "engines.vscode is " + manifest.engines?.vscode + ".",
    "engines.vscode is not set.",
  );
  need(
    "enabledApiProposals",
    manifest.enabledApiProposals === undefined,
    "No proposed API is enabled.",
    "The manifest enables proposed API (enabledApiProposals); both stores refuse it.",
  );

  // The icon: a PNG file, 128 x 128, in the VSIX, never an SVG.
  const icon = manifest.icon;
  if (typeof icon !== "string" || icon === "") {
    add("icon", "FAIL", "The manifest has no icon.");
  } else if (isSvg(icon)) {
    add(
      "icon",
      "FAIL",
      "The icon " + icon + " is an SVG; both stores refuse an SVG icon. Use a 128 x 128 PNG.",
    );
  } else if (!at(icon)) {
    add("icon", "FAIL", "The icon " + icon + " is not in the VSIX.");
  } else {
    const size = pngSize(at(icon).read());
    if (!size) add("icon", "FAIL", "The icon " + icon + " is not a PNG file.");
    else if (size.width !== 128 || size.height !== 128)
      add(
        "icon",
        "FAIL",
        "The icon " + icon + " is " + size.width + " x " + size.height + " and must be 128 x 128.",
      );
    else add("icon", "PASS", "icon " + icon + " is a 128 x 128 PNG.");
  }

  need(
    "galleryBanner",
    /^#[0-9A-Fa-f]{6}$/.test(manifest.galleryBanner?.color ?? "") &&
      ["dark", "light"].includes(manifest.galleryBanner?.theme),
    "galleryBanner is " + JSON.stringify(manifest.galleryBanner) + ".",
    "galleryBanner needs a #rrggbb color and the theme dark or light.",
  );

  // Categories and keywords.
  const categories = manifest.categories;
  const badCategories = Array.isArray(categories)
    ? categories.filter((c) => !CATEGORIES.includes(c))
    : null;
  if (!Array.isArray(categories) || categories.length === 0)
    add("categories", "FAIL", "The manifest has no categories.");
  else if (badCategories.length > 0)
    add(
      "categories",
      "FAIL",
      "The categories " +
        badCategories.map((c) => JSON.stringify(c)).join(", ") +
        " are not Marketplace categories (" +
        CATEGORIES.join(", ") +
        ").",
    );
  else
    add(
      "categories",
      "PASS",
      "categories " + categories.join(", ") + " are Marketplace categories.",
    );
  need(
    "keywords",
    Array.isArray(manifest.keywords) &&
      manifest.keywords.length > 0 &&
      manifest.keywords.length <= 5,
    "keywords: " + (manifest.keywords ?? []).join(", ") + ".",
    "keywords must hold 1 to 5 entries (the Marketplace keeps at most 5).",
  );

  // README and CHANGELOG, and every image they reference. VS Code and both stores show an image of
  // an https address only: with a repository address the packed README points into it.
  const repository = addressOf(manifest.repository);
  const bases = readmeBases(manifest);
  for (const [rule, name] of [
    ["README", "README.md"],
    ["CHANGELOG", "CHANGELOG.md"],
  ]) {
    const entry = at(name);
    if (!entry) {
      add(rule, "FAIL", name + " is not in the VSIX.");
      continue;
    }
    const text = entry.read().toString("utf8");
    const bad = [];
    const refs = imagesOf(text);
    for (const ref of refs) {
      if (isSvg(ref)) bad.push(ref + " is an SVG; both stores refuse SVG images");
      else if (bases && ref.startsWith(bases.images + "/")) {
        const path = decodeURIComponent(ref.slice(bases.images.length + 1).split(/[?#]/)[0]);
        if (!at(path)) bad.push(ref + " is not a file of the extension");
      } else if (/^https:\/\//i.test(ref)) continue;
      else if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//"))
        bad.push(ref + " is neither a file of the VSIX nor an https URL");
      else {
        const path = posix.normalize(
          decodeURIComponent(ref.split(/[?#]/)[0]).replace(/^\.?\//, ""),
        );
        if (path.startsWith("..") || !at(path)) bad.push(ref + " is not in the VSIX");
        else
          bad.push(
            repository
              ? ref + " does not point into the repository " + repository
              : ref + " is a link inside the VSIX, and no page shows a picture without an address",
          );
      }
    }
    if (bad.length > 0)
      add(rule, "FAIL", name + " references an image that does not work: " + bad.join("; ") + ".");
    else if (rule === "README" && refs.length === 0 && !repository)
      add(
        rule,
        "PASS",
        name + " is in the VSIX, without pictures: they need the repository address.",
      );
    else add(rule, "PASS", name + " is in the VSIX and its " + refs.length + " image(s) resolve.");
  }

  // The README screenshots of section 24.2. One that is not there yet is reported MISSING: it does
  // not pass, and it is not BLOCKED (nothing but the person-owned facts is); --strict fails on it.
  for (const name of SCREENSHOTS) {
    const file = at("media/screenshots/" + name + ".png");
    if (!file)
      add(
        "screenshot " + name,
        "MISSING",
        "media/screenshots/" + name + ".png is not in the VSIX.",
      );
    else if (!pngSize(file.read()))
      add("screenshot " + name, "FAIL", "media/screenshots/" + name + ".png is not a PNG file.");
    else add("screenshot " + name, "PASS", "media/screenshots/" + name + ".png is a PNG file.");
  }

  // The notices of what the VSIX holds of others.
  const notices = at("THIRD-PARTY-NOTICES.txt")?.read().toString("utf8");
  if (notices === undefined)
    add("notices", "FAIL", "THIRD-PARTY-NOTICES.txt is not in the VSIX (section 24.1).");
  else {
    const wanted = NOTICES.flatMap(([file, names]) =>
      [...files.keys()].some((name) => file.test(name)) ? names(vsix.platform) : [],
    );
    const unnamed = wanted.filter((name) => !notices.includes("\n" + name + " "));
    const paths = localPaths(notices, root);
    need(
      "notices",
      unnamed.length === 0 && paths.length === 0,
      "THIRD-PARTY-NOTICES.txt names " +
        (notices.match(/^\[(npm|crate)\] /gm) ?? []).length +
        " programs of others with their licences.",
      unnamed.length > 0
        ? "THIRD-PARTY-NOTICES.txt does not name " + unnamed.join(", ") + "."
        : "THIRD-PARTY-NOTICES.txt holds a path of this computer.",
    );
  }

  // The package.
  need(
    "size",
    vsix.sizeBytes < MAX_VSIX_BYTES,
    "The VSIX is " + (vsix.sizeBytes / 1048576).toFixed(1) + " MB, under 100 MB.",
    "The VSIX is " +
      (vsix.sizeBytes / 1048576).toFixed(1) +
      " MB; both stores accept less than 100 MB.",
  );
  // vsce keeps every file a `!` line of .vscodeignore matches, whatever stands below that line.
  const tests = [...files.keys()].filter((name) => /\/out\/test\/|\.test\.js$/.test(name));
  need(
    "tests",
    tests.length === 0,
    "The VSIX holds none of LEMON's own tests.",
    "The VSIX holds " + tests.length + " files of LEMON's own tests, " + tests[0] + " for one.",
  );
  if (!vsix.hasVsixManifest) add("target", "FAIL", "The VSIX has no extension.vsixmanifest.");
  else if (!TARGETS.includes(vsix.platform ?? ""))
    add(
      "target",
      "FAIL",
      "extension.vsixmanifest does not list a target platform (TargetPlatform is " +
        JSON.stringify(vsix.platform) +
        "; one of " +
        TARGETS.join(", ") +
        ").",
    );
  else
    add(
      "target",
      "PASS",
      "extension.vsixmanifest lists the target platform " + vsix.platform + ".",
    );

  // The three facts that are the person's (section 20.3). Open VSX asks for the repository field.
  if (!repository)
    add(
      "repository",
      "BLOCKED",
      "repository and bugs are not set: the address of a public repository is the person's to name. Until then the README is packed without its pictures, so neither the stores nor the extension's page in VS Code show a screenshot; the files are in the VSIX under media/screenshots.",
    );
  else if (!bases)
    add(
      "repository",
      "FAIL",
      "The repository " +
        JSON.stringify(repository) +
        " is not an https URL of GitHub or GitLab, so the README's images have no address.",
    );
  else if (!addressOf(manifest.bugs))
    add("repository", "FAIL", "The repository is set but bugs is not.");
  else add("repository", "PASS", "repository " + repository + " and bugs are set.");

  // A license that is chosen needs its file (Open VSX).
  const license = manifest.license;
  if (!license || license === "UNLICENSED")
    add(
      "license",
      "BLOCKED",
      "The license is the person's choice; until then license stays UNLICENSED and the package runs with --skip-license.",
    );
  else if (![...files.keys()].some((n) => /^extension\/licen[sc]e(\.[a-z]+)?$/i.test(n)))
    add(
      "license",
      "FAIL",
      "The license " + license + " is chosen but the VSIX has no LICENSE file (Open VSX needs it).",
    );
  else add("license", "PASS", "license " + license + " and its LICENSE file are in the VSIX.");
  if (manifest.publisher === PLACEHOLDER_PUBLISHER)
    add(
      "publisher",
      "BLOCKED",
      "The publisher " +
        PLACEHOLDER_PUBLISHER +
        " stands until the person names their publisher account.",
    );
  return rules;
}

/** The README screenshots of section 24.2: extension/media/screenshots/<name>.png. */
export const SCREENSHOTS = ["window", "map", "approval", "run", "changes", "remote"];

/** The ids that may be BLOCKED: the facts that are the person's, each with its resume point. */
export const RESUME = {
  license:
    "the person chooses the license; then `license` in extension/package.json names it and its text goes to extension/LICENSE.txt, which scripts/package-extension.mjs then packs.",
  publisher:
    "the person makes the publisher account (Marketplace) and the namespace (Open VSX) and names it; then `publisher` in extension/package.json takes that name.",
  repository:
    "the person names a public repository on GitHub or GitLab that holds this commit; then `repository` and `bugs` in extension/package.json take its address, scripts/package-extension.mjs packs the README with its pictures and points them there, and the extension's page in VS Code is opened once more to see them.",
};
export const PERSON_OWNED = Object.keys(RESUME);

// ---- L6: refusals ---------------------------------------------------------------------------
const png = (width, height) => {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};
const entry = (data) => ({ size: data.length, read: () => data });

/** A synthetic good VSIX model; each L6 case breaks one thing in it. */
function sample() {
  const manifest = {
    name: "sample-ext",
    publisher: "someone",
    version: "1.0.0",
    license: "MIT",
    icon: "media/icon.png",
    galleryBanner: { color: "#1F1F1F", theme: "dark" },
    engines: { vscode: "^1.95.0" },
    categories: ["AI", "Other"],
    keywords: ["agents"],
    repository: { type: "git", url: "https://github.com/someone/sample.git" },
    bugs: { url: "https://github.com/someone/sample/issues" },
  };
  const shot = readmeBases(manifest).images + "/media/shot.png";
  // The names the notices must give for the files below, and one licence text for all.
  const named = NOTICES.flatMap(([, names]) => names("linux-x64"));
  const files = new Map([
    ["extension/media/icon.png", entry(png(128, 128))],
    ["extension/media/shot.png", entry(png(10, 10))],
    ["extension/README.md", entry(Buffer.from("# Sample\n\n![shot](" + shot + ")\n"))],
    ["extension/CHANGELOG.md", entry(Buffer.from("# Changelog\n"))],
    ...SCREENSHOTS.map((n) => [`extension/media/screenshots/${n}.png`, entry(png(1600, 964))]),
    ["extension/LICENSE.txt", entry(Buffer.from("MIT\n"))],
    ["extension/media/webview.js", entry(Buffer.from("react"))],
    ["extension/media/codicons/codicon.ttf", entry(Buffer.from("font"))],
    ["extension/bin/linux-x64/lemon-host", entry(Buffer.from("host"))],
    [
      "extension/THIRD-PARTY-NOTICES.txt",
      entry(Buffer.from("NOTICES\n" + named.map((n) => n + " 1.0.0\nLicense: MIT\n").join("\n"))),
    ],
  ]);
  return { manifest, files, sizeBytes: 1000, platform: "linux-x64", hasVsixManifest: true };
}

/** The L6 cases: [name, change, rule id that must fail, words its sentence must hold]. */
const CASES = [
  [
    "a README screenshot that is not there yet",
    (v) => v.files.delete("extension/media/screenshots/remote.png"),
    "screenshot remote",
    "is not in the VSIX",
    "MISSING",
  ],
  [
    "a test suite in the VSIX",
    (v) => v.files.set("extension/out/test/suite/real.js", entry(Buffer.from("test"))),
    "tests",
    "holds 1 files of LEMON's own tests, extension/out/test/suite/real.js for one",
  ],
  [
    "an SVG icon",
    (v) => (
      (v.manifest.icon = "media/lemon.svg"),
      v.files.set("extension/media/lemon.svg", entry(Buffer.from("<svg/>")))
    ),
    "icon",
    "is an SVG",
  ],
  [
    "an icon of 64 x 64",
    (v) => v.files.set("extension/media/icon.png", entry(png(64, 64))),
    "icon",
    "must be 128 x 128",
  ],
  [
    "a missing README image",
    (v) => v.files.set("extension/README.md", entry(Buffer.from("![x](media/missing.png)\n"))),
    "README",
    "is not in the VSIX",
  ],
  [
    "a README image with no address although the repository is named",
    (v) => v.files.set("extension/README.md", entry(Buffer.from("![x](media/shot.png)\n"))),
    "README",
    "does not point into the repository",
  ],
  [
    "a README image with no address and no repository",
    (v) => {
      delete v.manifest.repository;
      delete v.manifest.bugs;
      v.files.set("extension/README.md", entry(Buffer.from("![x](media/shot.png)\n")));
    },
    "README",
    "is a link inside the VSIX",
  ],
  [
    "a README image that its repository does not hold",
    (v) =>
      v.files.set(
        "extension/README.md",
        entry(Buffer.from("![x](https://github.com/someone/sample/raw/HEAD/extension/no.png)\n")),
      ),
    "README",
    "is not a file of the extension",
  ],
  [
    "no repository address",
    (v) => {
      delete v.manifest.repository;
      delete v.manifest.bugs;
    },
    "repository",
    "is the person's to name",
    "BLOCKED",
  ],
  [
    "a repository whose files have no address",
    (v) => (v.manifest.repository = "https://example.invalid/sample.git"),
    "repository",
    "is not an https URL of GitHub or GitLab",
  ],
  [
    "no third-party notices",
    (v) => v.files.delete("extension/THIRD-PARTY-NOTICES.txt"),
    "notices",
    "is not in the VSIX",
  ],
  [
    "third-party notices without the icon font",
    (v) => {
      const name = "extension/THIRD-PARTY-NOTICES.txt";
      const text = v.files.get(name).read().toString("utf8").replace("@vscode/codicons", "other");
      v.files.set(name, entry(Buffer.from(text)));
    },
    "notices",
    "does not name [npm] @vscode/codicons",
  ],
  [
    "an SVG README image",
    (v) =>
      v.files.set(
        "extension/README.md",
        entry(Buffer.from('<img src="https://example.invalid/a.svg">\n')),
      ),
    "README",
    "is an SVG",
  ],
  [
    "a bad category",
    (v) => (v.manifest.categories = ["AI", "Cool Stuff"]),
    "categories",
    "are not Marketplace categories",
  ],
  [
    "a proposed API",
    (v) => (v.manifest.enabledApiProposals = ["chatParticipant"]),
    "enabledApiProposals",
    "proposed API",
  ],
  ["a bad name", (v) => (v.manifest.name = "Bad Name"), "name", "must match"],
  ["a version that is not SemVer", (v) => (v.manifest.version = "1.0"), "version", "is not SemVer"],
  ["no engines.vscode", (v) => delete v.manifest.engines, "engines.vscode", "is not set"],
  ["no target platform", (v) => (v.platform = null), "target", "does not list a target platform"],
  ["a VSIX of 100 MB", (v) => (v.sizeBytes = MAX_VSIX_BYTES), "size", "less than 100 MB"],
  [
    "a license with no LICENSE file",
    (v) => v.files.delete("extension/LICENSE.txt"),
    "license",
    "no LICENSE file",
  ],
  [
    "more than 5 keywords",
    (v) => (v.manifest.keywords = ["a", "b", "c", "d", "e", "f"]),
    "keywords",
    "1 to 5",
  ],
];

/** Runs L6. Returns the lines to print and whether every case was refused as it should be. */
export function selfTest() {
  const lines = [];
  let ok = true;
  const good = checkListing(sample());
  const goodFail = good.filter((r) => r.status !== "PASS");
  if (goodFail.length > 0) {
    ok = false;
    lines.push(
      "FAIL the sample listing is not clean: " +
        goodFail.map((r) => r.id + ": " + r.message).join(" | "),
    );
  } else lines.push("ok   the sample listing passes every rule");
  for (const [name, change, id, words, status = "FAIL"] of CASES) {
    const model = sample();
    change(model);
    const rule = checkListing(model).find((r) => r.id === id);
    if (rule && rule.status === status && rule.message.includes(words)) {
      lines.push(
        "ok   " +
          name +
          (status === "FAIL" ? " is refused: " : " is reported " + status + ": ") +
          rule.message,
      );
    } else {
      ok = false;
      lines.push(
        "FAIL " +
          name +
          " was not refused as " +
          id +
          " with " +
          JSON.stringify(words) +
          ": " +
          JSON.stringify(rule),
      );
    }
  }
  return { lines, ok };
}

// ---- main -----------------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const selfOnly = args.includes("--self-test");
  const strict = args.includes("--strict");
  let failed = false;

  if (!selfOnly) {
    const native = process.platform + "-" + (process.arch === "arm64" ? "arm64" : "x64");
    const version = JSON.parse(
      readFileSync(join(root, "extension", "package.json"), "utf8"),
    ).version;
    let vsix = option("--vsix");
    if (!vsix) {
      vsix = join(root, "out", "lemon-vscode-" + version + "-" + native + ".vsix");
      if (!existsSync(vsix)) {
        console.log("No " + vsix + ": packing it first.");
        const build = spawnSync(
          process.execPath,
          [join(root, "scripts", "package-extension.mjs")],
          {
            cwd: root,
            stdio: "inherit",
          },
        );
        if (build.status !== 0) {
          console.error("CHECK-LISTING: FAIL (the VSIX could not be packed)");
          process.exit(1);
        }
      }
    }
    vsix = resolve(vsix);
    if (!existsSync(vsix) || !statSync(vsix).isFile()) {
      console.error("CHECK-LISTING: FAIL (no such VSIX: " + vsix + ")");
      process.exit(1);
    }
    console.log("L5 " + vsix);
    const rules = checkListing(openVsix(vsix));
    for (const rule of rules) {
      const tag = {
        PASS: "ok     ",
        FAIL: "FAIL   ",
        BLOCKED: "BLOCKED",
        NOTE: "note   ",
        MISSING: "MISSING",
      }[rule.status];
      console.log(tag + " " + rule.id + ": " + rule.message);
    }
    const stray = rules.filter((r) => r.status === "BLOCKED" && !PERSON_OWNED.includes(r.id));
    const blocked = rules.filter((r) => r.status === "BLOCKED").map((r) => r.id);
    const failures = rules.filter((r) => r.status === "FAIL");
    const missing = rules
      .filter((r) => r.status === "MISSING")
      .map((r) => r.id.replace("screenshot ", "") + ".png");
    if (missing.length > 0)
      console.log("MISSING screenshots (to refresh as a follow-up): " + missing.join(", "));
    // What the person decides, and where the work goes on (docs/extension.md section 20.3).
    for (const id of blocked.filter((id) => PERSON_OWNED.includes(id)))
      console.log("OPEN     " + id + ": " + RESUME[id]);
    const l5 = failures.length === 0 && stray.length === 0 && !(strict && missing.length > 0);
    if (!l5) failed = true;
    console.log(
      "L5 " +
        (l5 ? "PASS" : "FAIL") +
        " (BLOCKED: " +
        (blocked.join(", ") || "none") +
        "; person-owned: " +
        PERSON_OWNED.join(", ") +
        ")",
    );
  }

  console.log("L6 refusals");
  const { lines, ok } = selfTest();
  for (const line of lines) console.log(line);
  console.log("L6 " + (ok ? "PASS" : "FAIL"));
  if (!ok) failed = true;
  console.log("CHECK-LISTING: " + (failed ? "FAIL" : "PASS"));
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
