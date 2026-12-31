// The parts that make a package: the icons, the resources of Windows programs, the archive and what
// the macOS bundle says about itself (docs/desktop.md sections 18.1, 18.3 and 18.5).
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SIZES, iconFolder } from "../../scripts/icons.mjs";
import { BUILD_FILE, listFiles, writeBuildFile } from "../../scripts/package/common.mjs";
import { windowsZip } from "../../scripts/package/electron.mjs";
import {
  appKeys,
  helperKeys,
  numbers,
  withKeys,
  writeBundle,
} from "../../scripts/package/macos.mjs";
import {
  TYPE,
  brand,
  readResources,
  readVersion,
  writeResources,
} from "../../scripts/package/pe.mjs";
import { writeTarGz } from "../../scripts/package/tar.mjs";
import { setupProgram } from "../../scripts/package/windows.mjs";
import { makeBox, manifest, root, run, standIn, tree } from "./support.mjs";

const WINDOWS_PROGRAM = "x86_64-pc-windows-gnu";

test("scripts/icons.mjs draws the icons of the repository again, byte for byte", () => {
  const done = run(process.execPath, ["scripts/icons.mjs", "--check"], { cwd: root });
  assert.equal(done.code, 0, done.all);
});

test("the icon files hold the pictures of every size", () => {
  const picture = (size) => readFileSync(join(iconFolder, `${size}.png`));
  for (const size of SIZES) {
    assert.equal(picture(size).readUInt32BE(16), size);
    assert.equal(picture(size).readUInt32BE(20), size);
    // Colour with a transparent ground.
    assert.equal(picture(size)[25], 6);
  }
  const ico = readFileSync(join(iconFolder, "lemonade.ico"));
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1]);
  const inIco = [...Array(ico.readUInt16LE(4)).keys()].map((i) => {
    const at = 6 + 16 * i;
    const [length, offset] = [ico.readUInt32LE(at + 8), ico.readUInt32LE(at + 12)];
    const bytes = ico.subarray(offset, offset + length);
    const size = ico[at] || 256;
    assert.ok(bytes.equals(picture(size)), `${size} in lemonade.ico`);
    return size;
  });
  assert.deepEqual(inIco, [16, 24, 32, 48, 64, 128, 256]);

  const icns = readFileSync(join(iconFolder, "lemonade.icns"));
  assert.equal(icns.toString("latin1", 0, 4), "icns");
  assert.equal(icns.readUInt32BE(4), icns.length);
  // Apple's names for the sizes that are used on a screen, with those for two pixels at a point.
  const sizes = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512 };
  const found = {};
  for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) {
    const type = icns.toString("latin1", at, at + 4);
    found[type] = icns.subarray(at + 8, at + icns.readUInt32BE(at + 4));
  }
  assert.deepEqual(Object.keys(found).sort(), Object.keys(sizes).sort());
  for (const [type, size] of Object.entries(sizes))
    assert.ok(found[type].equals(picture(size)), type);
});

const ABOUT = {
  ico: readFileSync(join(iconFolder, "lemonade.ico")),
  version: "1.2.3-beta.4",
  name: "LEMON",
  maker: "TYPE-ALLEGRO",
  copyright: "Copyright",
  description: "레몬 window",
  original: "lemonade-app.exe",
};

test("a Windows program gets LEMON's icon, name, version and maker", (t) => {
  const box = makeBox(t);
  const plain = readFileSync(standIn(WINDOWS_PROGRAM));
  const branded = brand(plain, ABOUT);
  const resources = readResources(branded);
  const kinds = new Set(resources.map(({ type }) => type));
  for (const type of [TYPE.icon, TYPE.groupIcon, TYPE.version]) assert.ok(kinds.has(type));
  const { texts, numbers: four } = readVersion(
    resources.find(({ type }) => type === TYPE.version).data,
  );
  assert.equal(four, "1.2.3.0");
  assert.equal(texts.ProductName, "LEMON");
  assert.equal(texts.CompanyName, "TYPE-ALLEGRO");
  assert.equal(texts.FileDescription, "레몬 window");
  assert.equal(texts.ProductVersion, "1.2.3-beta.4");
  assert.equal(texts.OriginalFilename, "lemonade-app.exe");
  // Without a picture it gets all but the icon.
  const bare = readResources(brand(plain, { ...ABOUT, ico: null }));
  assert.deepEqual(
    bare.map(({ type }) => type),
    [TYPE.version],
  );
  // Done twice it is the same, and what is not of the resources stays where it was.
  assert.ok(brand(branded, ABOUT).equals(branded));
  assert.deepEqual(
    readResources(writeResources(plain, resources)).map(({ type, name }) => [type, name]),
    resources.map(({ type, name }) => [type, name]),
  );
  // The linker writes when it ran. Two builds of one commit have the time of the commit there.
  const later = Buffer.from(plain);
  const stamp = later.readUInt32LE(0x3c) + 8;
  later.writeUInt32LE(plain.readUInt32LE(stamp) + 60, stamp);
  assert.ok(!brand(later, ABOUT).equals(branded));
  const time = 1_700_000_000;
  assert.equal(brand(plain, { ...ABOUT, time }).readUInt32LE(stamp), time);
  assert.ok(brand(later, { ...ABOUT, time }).equals(brand(plain, { ...ABOUT, time })));
  // A reader that is not ours finds the same.
  const path = join(box.folder, "branded.exe");
  writeFileSync(path, branded);
  const seen = run("x86_64-w64-mingw32-objdump", ["-p", path]);
  assert.equal(seen.code, 0, seen.all);
  assert.match(seen.out, /The \.rsrc Resource Directory section/);
});

test("a program that is signed is not changed", () => {
  const signed = Buffer.from(readFileSync(standIn(WINDOWS_PROGRAM)));
  const header = signed.readUInt32LE(0x3c);
  // The entry for the signature in the table of a 64-bit program.
  signed.writeUInt32LE(512, header + 24 + 112 + 8 * 4);
  signed.writeUInt32LE(8, header + 24 + 112 + 8 * 4 + 4);
  assert.throws(() => brand(signed, ABOUT), /signed/);
});

test("the setup program asks for no administrator and knows long paths", () => {
  const program = setupProgram(standIn(WINDOWS_PROGRAM));
  const { data } = readResources(program).find(({ type }) => type === TYPE.manifest);
  const text = Buffer.from(data).toString("utf8");
  assert.match(text, /level="asInvoker" uiAccess="false"/);
  assert.match(text, /<longPathAware [^>]*>true</);
  assert.match(text, /name="Microsoft.Windows.Common-Controls" version="6.0.0.0"/);
});

test("an archive depends on nothing but the files, and other programs read it", async (t) => {
  const box = makeBox(t);
  const folder = join(box.folder, "lemonade 1");
  mkdirSync(join(folder, "빈 folder"), { recursive: true });
  mkdirSync(join(folder, "b", "x".repeat(90)), { recursive: true });
  writeFileSync(join(folder, "b", "x".repeat(90), "y".repeat(60)), "long");
  writeFileSync(join(folder, "a program"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(folder, "가 나.txt"), "z".repeat(513));
  const pack = async (name, options) => {
    const file = join(box.folder, name);
    await writeTarGz(file, folder, { time: 1_700_000_000, ...options });
    return file;
  };
  const one = await pack("1.tar.gz");
  utimesSync(join(folder, "a program"), 1, 1);
  assert.ok(readFileSync(one).equals(readFileSync(await pack("2.tar.gz"))));

  const unpacked = join(box.folder, "out");
  mkdirSync(unpacked);
  const done = run("tar", ["-xzf", one, "-C", unpacked]);
  assert.equal(done.all, "");
  assert.deepEqual(tree(join(unpacked, "lemonade 1")), tree(folder));
  const list = run("tar", ["-tvzf", one, "--utc"]).out;
  assert.match(list, /-rwxr-xr-x 0\/0 +10 2023-11-14 22:13 lemonade 1\/a program/);

  // For Windows: without the folder itself, and no file is marked as a program.
  const plain = run("tar", ["-tvzf", await pack("3.tar.gz", { top: false, plain: true })]).out;
  assert.match(plain, /^-rw-r--r-- .* a program$/m);
  writeFileSync(join(folder, "n".repeat(120)), "");
  await assert.rejects(pack("4.tar.gz"), /too long/);
});

test("without Electron for Windows the script names the command that fetches it", (t) => {
  const box = makeBox(t);
  assert.match(
    windowsZip(join(box.folder, "nothing")).problem,
    /is not in the cache of Electron\. Run: node scripts\/package\/electron\.mjs fetch windows-x64/,
  );
  const { version } = JSON.parse(
    readFileSync(join(root, "node_modules/electron/package.json"), "utf8"),
  );
  writeFileSync(join(box.folder, `electron-v${version}-win32-x64.zip`), "not it");
  assert.match(
    windowsZip(box.folder).problem,
    /is not the file that Electron published\. Delete it\./,
  );
});

test("the list of a package names its own files and follows no link", (t) => {
  const box = makeBox(t);
  // Like the folder for macOS: a framework with links inside, and a link to the apps of the computer.
  const stage = join(box.folder, "stage");
  const apps = join(box.folder, "apps of the computer");
  mkdirSync(join(stage, "framework", "Versions", "A"), { recursive: true });
  mkdirSync(apps);
  writeFileSync(join(stage, "framework", "Versions", "A", "library"), "library");
  writeFileSync(join(apps, "another app"), "not of the package");
  symlinkSync("A", join(stage, "framework", "Versions", "Current"));
  symlinkSync("Versions/Current/library", join(stage, "framework", "library"));
  symlinkSync(apps, join(stage, "Applications"));
  assert.deepEqual(listFiles(stage), [join(stage, "framework", "Versions", "A", "library")]);
  writeBuildFile(stage, stage, { name: "lemonade-test" });
  const about = JSON.parse(readFileSync(join(stage, BUILD_FILE), "utf8"));
  assert.deepEqual([about.files, about.bytes], [1, "library".length]);
  assert.deepEqual(Object.keys(about.sha256), ["framework/Versions/A/library"]);
});

/** The plist of Electron.app in short, with containers that hold the same keys. */
const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleExecutable</key>
	<string>Electron</string>
	<key>CFBundleIconFile</key>
	<string>electron.icns</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>LSEnvironment</key>
	<dict>
		<key>CFBundleName</key>
		<string>inside</string>
		<key>Empty</key>
		<dict/>
	</dict>
	<key>CFBundleName</key>
	<string>Electron</string>
	<key>NSCameraUsageDescription</key>
	<string>This app needs access to the camera</string>
	<key>NSHighResolutionCapable</key>
	<true/>
</dict>
</plist>
`;

/** What a reader of plists that is not ours finds in the text. */
function plist(text) {
  const script =
    "import json, plistlib, sys; print(json.dumps(plistlib.loads(sys.stdin.buffer.read())))";
  const done = run("python3", ["-I", "-c", script], { input: text });
  assert.equal(done.code, 0, done.all);
  return JSON.parse(done.out);
}

test("the plist of the macOS app says LEMON and keeps the rest", () => {
  const changed = plist(withKeys(PLIST, appKeys("0.1.0-beta.0")));
  assert.deepEqual(changed, {
    CFBundleDisplayName: "LEMON",
    CFBundleExecutable: "lemonade-app",
    CFBundleIconFile: "lemonade.icns",
    CFBundleIdentifier: "com.type-allegro.lemonade",
    LSEnvironment: { CFBundleName: "inside", Empty: {} },
    CFBundleName: "LEMON",
    NSHighResolutionCapable: true,
    CFBundleShortVersionString: "0.1.0",
    CFBundleVersion: "0.1.0",
    LSApplicationCategoryType: "public.app-category.developer-tools",
    NSHumanReadableCopyright: "Copyright (c) 2026 TYPE-ALLEGRO",
  });
  assert.equal(plist(withKeys(PLIST, { CFBundleName: "a <b> & c" })).CFBundleName, "a <b> & c");
  assert.equal(helperKeys("LEMON Helper").CFBundleIdentifier, "com.type-allegro.lemonade.helper");
  assert.equal(
    helperKeys("LEMON Helper (GPU)").CFBundleIdentifier,
    "com.type-allegro.lemonade.helper.GPU",
  );
  assert.equal(numbers("12.3.4"), "12.3.4");
});

test("the macOS bundle has LEMON's names where Electron looks for them", (t) => {
  const box = makeBox(t);
  // Electron.app in short: a framework with its links, and two of the helpers.
  const dist = join(box.folder, "dist");
  const contents = join(dist, "Electron.app", "Contents");
  const put = (path, text) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  put(join(contents, "Info.plist"), PLIST);
  put(join(contents, "MacOS", "Electron"), "program");
  put(join(contents, "Resources", "electron.icns"), "icon");
  put(join(contents, "Resources", "default_app.asar"), "default");
  const helpers = ["Electron Helper", "Electron Helper (GPU)"];
  for (const helper of helpers) {
    put(join(contents, "Frameworks", helper + ".app", "Contents", "Info.plist"), PLIST);
    put(join(contents, "Frameworks", helper + ".app", "Contents", "MacOS", helper), "helper");
  }
  const framework = join(contents, "Frameworks", "Electron Framework.framework");
  put(join(framework, "Versions", "A", "Electron Framework"), "library");
  symlinkSync("A", join(framework, "Versions", "Current"));
  for (const file of ["LICENSE", "LICENSES.chromium.html"]) put(join(dist, file), file);
  put(join(box.folder, "host"), "host");

  const stage = join(box.folder, "stage");
  const resources = writeBundle(stage, dist, join(box.folder, "host"));
  const app = join(stage, "LEMON.app", "Contents");
  assert.equal(resources, join(app, "Resources"));
  assert.deepEqual(readdirSync(join(app, "MacOS")), ["lemonade-app"]);
  assert.deepEqual(readdirSync(join(app, "Frameworks")).sort(), [
    "Electron Framework.framework",
    "LEMON Helper (GPU).app",
    "LEMON Helper.app",
  ]);
  for (const helper of ["LEMON Helper", "LEMON Helper (GPU)"]) {
    const inside = join(app, "Frameworks", helper + ".app", "Contents");
    assert.deepEqual(readdirSync(join(inside, "MacOS")), [helper]);
    const { CFBundleExecutable, CFBundleName } = plist(readFileSync(join(inside, "Info.plist")));
    assert.deepEqual([CFBundleExecutable, CFBundleName], [helper, helper]);
  }
  const link = join(app, "Frameworks", "Electron Framework.framework", "Versions", "Current");
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readlinkSync(link), "A");
  assert.equal(
    plist(readFileSync(join(app, "Info.plist"))).CFBundleShortVersionString,
    numbers(manifest.version),
  );
  assert.ok(
    readFileSync(join(resources, "lemonade.icns")).equals(
      readFileSync(join(iconFolder, "lemonade.icns")),
    ),
  );
  assert.equal(readFileSync(join(resources, "bin", "lemonade-host"), "utf8"), "host");
  for (const gone of ["electron.icns", "default_app.asar"])
    assert.ok(!existsSync(join(resources, gone)));
  assert.ok(existsSync(join(resources, "LICENSES.chromium.html")));
});
