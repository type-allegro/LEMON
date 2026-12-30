// get-lemon.sh (docs/inside.md section 10), run as its one line runs it: the script comes in on the
// standard input of a shell. The releases and the packages are folders that the test made, told as
// file: addresses, and the install.sh of each package is a stand-in, so nothing is installed.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { newest } from "../../desktop/update/release.ts";
import { PLACES } from "../../desktop/update/updates.ts";
import { makeBox, root, run, sha256, unchanged, until } from "./support.mjs";

const script = readFileSync(join(root, "get-lemon.sh"), "utf8");

/** What the script may use beside curl or wget. */
const PROGRAMS = ["sh", "grep", "mktemp", "rm", "uname", "sha256sum", "tar", "gzip", "setsid"];

const INSTALL = `#!/bin/sh
printf '%s\\n' "$0" >>"$LEMONADE_TEST_NOTES/installed"
if [ -e "$LEMONADE_TEST_NOTES/refuse" ]; then
  echo "stand-in: LEMON is open. Nothing was changed." >&2
  exit 1
fi
echo "stand-in: LEMON is installed."
`;

const archive = (version) => `lemonade-${version}-linux-x64.tar.gz`;

/** Sentences in English and in Korean, as the script says them. */
const getting = (version) => [
  `Getting LEMON ${version} for Linux.`,
  `LEMON ${version}의 Linux 패키지를 다운로드합니다.`,
];
const CHECKED = [
  "The package has the SHA-256 that the release names.",
  "패키지의 SHA-256이 릴리스에 적힌 값과 같습니다.",
];
const INSTALLED = ["stand-in: LEMON is installed.", "stand-in: LEMON is installed."];
const refused = (en, ko) => [`${en}, so nothing was changed.`, `${ko} 아무것도 바꾸지 않았습니다.`];
const LANGUAGES = [
  { LANG: "C.UTF-8", index: 0 },
  { LANG: "ko_KR.UTF-8", index: 1 },
];

/** What the service tells about a file of a release. */
const asset = (tag, name) => ({
  url: "https://api.github.com/repos/type-allegro/LEMON/releases/assets/1",
  id: 1,
  name,
  label: "",
  uploader: { login: "type-allegro", id: 2, type: "Organization", site_admin: false },
  content_type: "application/octet-stream",
  state: "uploaded",
  size: 1,
  download_count: 0,
  browser_download_url: `https://github.com/type-allegro/LEMON/releases/download/${tag}/${name}`,
});

/** Notes of a release that look like the list itself, for the reader of the list to pass over. */
const NOTES =
  'Notes: "tag_name": "v9.9.9", "draft": true, "assets": [{"name": ' +
  '"lemonade-9.9.9-linux-x64.tar.gz"}, {"name": "lemonade-9.9.9-linux-x64.tar.gz.sha256"}] ' +
  "\\ } ] 한글 {\r\n[";

/** A release as the service tells it, with these files in this order. */
const told = ({ tag, draft = false, names }) => ({
  url: "https://api.github.com/repos/type-allegro/LEMON/releases/3",
  id: 3,
  author: { login: "type-allegro", id: 2 },
  tag_name: tag,
  target_commitish: "main",
  name: `LEMON ${tag}`,
  draft,
  prerelease: tag.includes("-"),
  assets: names.map((name) => asset(tag, name)),
  body: NOTES,
  reactions: { total_count: 1, "+1": 1 },
});

/**
 * A folder for one test with a list of releases and the files of each. `go` runs the script with
 * the addresses of those folders, and LEMON stays closed unless a test says otherwise.
 */
function start(t) {
  const box = makeBox(t);
  const files = join(box.folder, "releases files");
  const list = join(box.folder, "releases.json");
  const env = {
    ...box.env,
    XDG_DATA_HOME: join(box.folder, "data"),
    LEMON_GET_RELEASES: pathToFileURL(list).href,
    LEMON_GET_FILES: pathToFileURL(files).href,
    LEMON_GET_START: "off",
  };

  /** The archive of a package with these files in its folder, and its SHA-256 beside it. */
  function pack(tag, version, content = { "install.sh": INSTALL }) {
    const top = archive(version).replace(/\.tar\.gz$/, "");
    const made = join(box.folder, "made", tag, top);
    rmSync(made, { recursive: true, force: true });
    mkdirSync(made, { recursive: true });
    for (const [name, text] of Object.entries(content)) writeFileSync(join(made, name), text);
    const folder = join(files, tag);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, archive(version));
    const done = run("tar", ["-czf", file, "-C", join(made, ".."), top]);
    assert.equal(done.code, 0, done.all);
    writeFileSync(file + ".sha256", sha256(file) + "  " + archive(version) + "\n");
    return file;
  }

  /**
   * Publishes releases in the order the service would give them. A release is `{ version }` with
   * a tag `v<version>`; `linux: false` leaves out the package, `sum: false` its SHA-256.
   */
  function publish(releases, { pretty = false } = {}) {
    rmSync(files, { recursive: true, force: true });
    rmSync(join(box.folder, "made"), { recursive: true, force: true });
    const listed = releases.map((release) => {
      const { version, tag = "v" + version, draft, linux = true, sum = true } = release;
      const names = [`lemonade-${version}-windows-x64-setup.exe`];
      if (linux) {
        pack(tag, version);
        names.push(archive(version));
        if (sum) names.push(archive(version) + ".sha256");
      }
      return told({ tag, draft, names });
    });
    writeFileSync(list, JSON.stringify(listed, null, pretty ? 2 : 0));
    return listed;
  }

  return {
    ...box,
    env,
    files,
    list,
    pack,
    publish,
    go: (more, { shell = "sh", text = script } = {}) =>
      run(shell, [], { cwd: box.folder, input: text, env: { ...env, ...more } }),
    /** The lines that the stand-ins of install.sh wrote down. */
    installed: () => read(join(box.folder, "notes", "installed")),
    /** The requests that the stand-ins of curl and wget wrote down. */
    requests: () => read(join(box.folder, "notes", "requests")),
    /** Nothing is left below the folder of temporary files, and nothing changed at home. */
    clean(what) {
      assert.deepEqual(readdirSync(box.temporary), [], what);
      unchanged(box.home, {}, what);
    },
  };
}

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);

/** A folder with these programs of the system alone, and stand-ins of the test. */
function programs(box, names, standIns = {}) {
  const bin = join(box.folder, "bin " + readdirSync(box.folder).length);
  mkdirSync(bin);
  for (const name of names) {
    if (name in standIns) continue;
    const found = run("sh", ["-c", "command -v " + name]).out.trim();
    assert.ok(found, name);
    symlinkSync(found, join(bin, name));
  }
  for (const [name, text] of Object.entries(standIns)) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

const REQUEST = 'printf \'%s\\n\' "$*" >>"$LEMONADE_TEST_NOTES/requests"\n';
/** curl itself, with what it was asked written down. */
const CURL = `#!/bin/sh\n${REQUEST}exec /usr/bin/curl "$@"\n`;

/** wget of GNU reads no file: address, so a stand-in does for it what the script asks of it. */
function wget(box) {
  const stand = join(box.folder, "wget.cjs");
  writeFileSync(
    stand,
    `const { copyFileSync } = require("node:fs");
const { fileURLToPath } = require("node:url");
const [quiet, agent, client, output, file, address, ...more] = process.argv.slice(2);
if (quiet !== "-q" || agent !== "-U" || output !== "-O" || more.length) process.exit(2);
try {
  copyFileSync(fileURLToPath(address), file);
} catch {
  process.exit(8);
}
`,
  );
  return `#!/bin/sh\n${REQUEST}exec "${process.execPath}" "${stand}" "$@"\n`;
}

/** The lines of a run that ended well, in one language. */
const said = (index, version) => [getting(version)[index], CHECKED[index], INSTALLED[index]];

function succeeded(box, done, version, what = "") {
  assert.equal(done.code, 0, what + done.all);
  assert.equal(done.err, "", what);
  assert.deepEqual(done.out.trim().split("\n"), said(0, version), what);
  const installed = box.installed();
  assert.equal(installed.length, 1, what);
  assert.ok(installed[0].startsWith(box.temporary + "/lemon-get."), what + installed[0]);
  const folder = `/${archive(version).replace(/\.tar\.gz$/, "")}/install.sh`;
  assert.ok(installed[0].endsWith(folder), what + installed[0]);
  rmSync(join(box.folder, "notes", "installed"));
  box.clean(what);
}

const MIXED = [
  // Newer than the one to take, and each lacks something.
  { version: "0.3.0", linux: false },
  { version: "0.2.1", draft: true },
  { version: "0.2.0", sum: false },
  // The one to take is not the first of the list.
  { version: "0.1.0" },
  { version: "0.1.1" },
  { version: "0.1.0-beta.0" },
];

for (const shell of ["dash", "bash"])
  test(`with ${shell} the newest release with the package of Linux and its SHA-256 is taken`, (t) => {
    const box = start(t);
    for (const pretty of [false, true]) {
      const listed = box.publish(MIXED, { pretty });
      // The app would take the same one.
      assert.equal(newest(listed, "0.0.0", "linux-x64.tar.gz").version, "0.1.1");
      succeeded(box, box.go({}, { shell }), "0.1.1", `pretty ${pretty}: `);
    }
  });

test("in Korean the same lines are Korean", (t) => {
  const box = start(t);
  box.publish([{ version: "1.0.0" }]);
  const done = box.go({ LANG: "ko_KR.UTF-8" });
  assert.equal(done.code, 0, done.all);
  assert.deepEqual(done.out.trim().split("\n"), said(1, "1.0.0"));
});

test("versions are ordered as the app orders them", (t) => {
  const box = start(t);
  for (const [older, newer] of [
    ["1.9.0", "1.10.0"],
    ["1.10.0", "2.0.0"],
    ["2.0.0-rc.1", "2.0.0"],
    ["1.0.0-beta.2", "1.0.0-beta.10"],
    ["1.0.0-beta.10", "1.0.0-rc.1"],
    ["1.0.0-alpha", "1.0.0-alpha.1"],
    ["1.0.0-1", "1.0.0-alpha"],
    ["1.0.0-rc-1", "1.0.0-rc-2"],
    ["0.9.9", "1.0.0-beta.0"],
  ])
    for (const order of [
      [older, newer],
      [newer, older],
    ]) {
      const listed = box.publish(order.map((version) => ({ version })));
      assert.equal(newest(listed, "0.0.0", "linux-x64.tar.gz").version, newer);
      succeeded(box, box.go(), newer, order.join(", ") + ": ");
    }
});

test("a release whose tag is not its version is taken by the version of its package", (t) => {
  const box = start(t);
  box.publish([
    { version: "1.0.0", tag: "first" },
    { version: "1.1.0", tag: "second" },
  ]);
  succeeded(box, box.go(), "1.1.0");
});

test("a package whose name or tag has another form is passed over", (t) => {
  const box = start(t);
  const listed = box.publish([{ version: "1.0.0" }]);
  listed.unshift(
    told({ tag: "v2", names: [archive("2"), archive("2") + ".sha256"] }),
    told({ tag: "a/b", names: [archive("3.0.0"), archive("3.0.0") + ".sha256"] }),
  );
  writeFileSync(box.list, JSON.stringify(listed));
  succeeded(box, box.go(), "1.0.0");
});

/** Each case is a way the script has to refuse, and the sentence it says then. */
function refusals(box) {
  const temporary = box.env.TMPDIR;
  const file = archive("1.0.0");
  const sum = () => join(box.files, "v1.0.0", file + ".sha256");
  const inside = () => join(box.files, "v1.0.0", file);
  const one = () => box.publish([{ version: "1.0.0" }]);
  const without =
    (...names) =>
    () => {
      one();
      return { PATH: programs(box, [...PROGRAMS.filter((name) => !names.includes(name)), "curl"]) };
    };
  const uname = (system, machine) => () => {
    one();
    const text = `#!/bin/sh\ncase $1 in -s) echo ${system} ;; -m) echo ${machine} ;; esac\n`;
    return { PATH: programs(box, [], { uname: text }) + ":" + box.env.PATH };
  };
  const notThis = (system) =>
    refused(`This is ${system}, not Linux x64`, `이 컴퓨터(${system})는 Linux x64가 아니어서`);
  const noList = refused(
    `No list of releases came from ${box.env.LEMON_GET_RELEASES}`,
    `${box.env.LEMON_GET_RELEASES}에서 릴리스 목록을 받지 못해`,
  );
  const notAList = refused(
    `The answer of ${box.env.LEMON_GET_RELEASES} is not a whole list of releases`,
    `${box.env.LEMON_GET_RELEASES}의 응답이 온전한 릴리스 목록이 아니어서`,
  );
  const answer = (text) => () => {
    one();
    writeFileSync(box.list, text);
  };
  const cut = (at) => () => {
    box.publish([{ version: "1.0.0" }, { version: "0.9.0" }]);
    const text = readFileSync(box.list, "utf8");
    writeFileSync(box.list, text.slice(0, at(text)));
  };
  const nothing = refused(
    "No release has the package of Linux with its SHA-256",
    "Linux 패키지와 SHA-256이 함께 있는 릴리스가 없어",
  );
  const releases = (list) => () => {
    box.publish(list);
  };
  const notWhole = (name) =>
    refused(`${name} did not arrive whole`, `${name} 파일을 끝까지 받지 못해`);
  const noSum = refused(
    `${file}.sha256 does not name the SHA-256 of ${file}`,
    `${file}.sha256 파일에 ${file} 파일의 SHA-256이 적혀 있지 않아`,
  );
  const before = [getting("1.0.0")];
  const checked = [getting("1.0.0"), CHECKED];
  return [
    ["macOS", uname("Darwin", "arm64"), notThis("Darwin arm64")],
    ["Linux on ARM", uname("Linux", "aarch64"), notThis("Linux aarch64")],
    [
      "neither curl nor wget",
      () => {
        one();
        return { PATH: programs(box, PROGRAMS) };
      },
      refused("Neither curl nor wget is installed", "curl과 wget이 모두 없어"),
    ],
    [
      "no sha256sum",
      without("sha256sum"),
      refused("sha256sum is not installed", "sha256sum 프로그램이 없어"),
    ],
    ["no tar", without("tar"), refused("tar is not installed", "tar 프로그램이 없어")],
    [
      "no folder for temporary files",
      () => {
        one();
        return { TMPDIR: join(temporary, "none") };
      },
      refused(
        `No folder could be made in ${join(temporary, "none")}`,
        `${join(temporary, "none")} 폴더 안에 폴더를 만들 수 없어`,
      ),
    ],
    [
      "no answer of the service",
      () => {
        one();
        rmSync(box.list);
      },
      noList,
    ],
    ["an empty answer", answer(""), notAList],
    ["an answer that is no list", answer('{"message": "Not Found", "status": "404"}'), notAList],
    ["an answer that is a page", answer("<html><body>[busy]</body></html>"), notAList],
    ["something after the list", answer("[] []"), notAList],
    ["a list cut in the middle", cut((text) => text.length / 2), notAList],
    ["a list cut after its first release", cut((text) => text.indexOf("}},{") + 3), notAList],
    ["a list without its last mark", cut((text) => text.length - 1), notAList],
    ["a list cut in the notes", cut((text) => text.lastIndexOf("한글")), notAList],
    ["a list without releases", answer("[]"), nothing],
    [
      "releases without the package of Linux or its SHA-256",
      releases([
        { version: "2.0.0", linux: false },
        { version: "1.5.0", sum: false },
        { version: "1.4.0", draft: true },
      ]),
      nothing,
    ],
    [
      "no SHA-256 file",
      () => {
        one();
        rmSync(sum());
      },
      notWhole(file + ".sha256"),
      before,
    ],
    [
      "no package",
      () => {
        one();
        rmSync(inside());
      },
      notWhole(file),
      before,
    ],
    [
      "a package that is cut off on the way",
      () => {
        one();
        const half = `#!/bin/sh
for one; do
  [ "$previous" = -o ] && out=$one
  previous=$one
done
case $one in *.tar.gz) printf half >"$out"; exit 18 ;; esac
exec /usr/bin/curl "$@"
`;
        return { PATH: programs(box, [], { curl: half }) + ":" + box.env.PATH };
      },
      notWhole(file),
      before,
    ],
    [
      "a SHA-256 file that is cut off",
      () => {
        one();
        writeFileSync(sum(), readFileSync(sum(), "utf8").slice(0, 40));
      },
      noSum,
      before,
    ],
    [
      "a SHA-256 file of another file",
      () => {
        one();
        writeFileSync(sum(), sha256(inside()) + "  other.tar.gz\n");
      },
      noSum,
      before,
    ],
    [
      "a SHA-256 that differs",
      () => {
        one();
        writeFileSync(inside(), Buffer.concat([readFileSync(inside()), Buffer.from("more")]));
      },
      refused(
        `${file} does not have the SHA-256 that the release names`,
        `${file} 파일의 SHA-256이 릴리스에 적힌 값과 달라`,
      ),
      before,
    ],
    [
      "a package that is no archive",
      () => {
        one();
        writeFileSync(inside(), "no archive");
        writeFileSync(sum(), sha256(inside()) + "  " + file + "\n");
      },
      refused(`${file} could not be unpacked`, `${file} 파일의 압축을 풀지 못해`),
      checked,
    ],
    [
      "a package without install.sh",
      () => {
        one();
        box.pack("v1.0.0", "1.0.0", { "uninstall.sh": "" });
      },
      refused(`${file} has no install.sh`, `${file} 파일에 install.sh가 없어`),
      checked,
    ],
  ];
}

test("each thing that does not fit ends with 1, one sentence, and nothing changed", async (t) => {
  for (const { LANG, index } of LANGUAGES) {
    const box = start(t);
    for (const [what, prepare, sentence, lines = []] of refusals(box)) {
      const env = prepare() ?? {};
      const done = box.go({ LANG, ...env });
      assert.equal(done.code, 1, `${what}: ${done.all}`);
      assert.equal(done.err, sentence[index] + "\n", what);
      assert.equal(done.out, lines.map((line) => line[index] + "\n").join(""), what);
      assert.deepEqual(box.installed(), [], what);
      box.clean(what);
    }
  }
});

test("when install.sh refuses, its words stand and the folder goes", (t) => {
  const box = start(t);
  box.publish([{ version: "1.0.0" }]);
  box.note("refuse");
  const done = box.go({ DISPLAY: ":0", LEMON_GET_START: "" });
  assert.equal(done.code, 1, done.all);
  assert.equal(done.err, "stand-in: LEMON is open. Nothing was changed.\n");
  assert.equal(done.out, getting("1.0.0")[0] + "\n" + CHECKED[0] + "\n");
  assert.equal(box.installed().length, 1);
  box.clean();
});

test("a script that is ended during the download leaves no folder", (t) => {
  const box = start(t);
  box.publish([{ version: "1.0.0" }]);
  // As the shell hears it when its terminal is closed, or Ctrl C is pressed.
  for (const signal of ["HUP", "INT", "TERM"]) {
    const ending = `#!/bin/sh\ncase "$*" in *.tar.gz) kill -${signal} $PPID; exit 0 ;; esac\nexec /usr/bin/curl "$@"\n`;
    const done = box.go({ PATH: programs(box, [], { curl: ending }) + ":" + box.env.PATH });
    assert.equal(done.code, 1, signal + ": " + done.all);
    assert.equal(done.err, "", signal);
    assert.equal(done.out, getting("1.0.0")[0] + "\n", signal);
    assert.deepEqual(box.installed(), [], signal);
    box.clean(signal);
  }
});

test("a script that arrives only in part does nothing", (t) => {
  const box = start(t);
  box.publish([{ version: "1.0.0" }]);
  const env = { PATH: programs(box, [], { curl: CURL }) + ":" + box.env.PATH };
  const lines = script.split("\n").slice(0, -1);
  const cuts = [];
  let at = 0;
  for (const line of lines) {
    cuts.push(at + Math.floor(line.length / 2), at + line.length, at + line.length + 1);
    at += line.length + 1;
  }
  // Every letter of the last line, which calls the function.
  for (let end = script.length - lines.at(-1).length - 1; end < script.length - 1; end++)
    cuts.push(end);
  for (const end of new Set(cuts.filter((cut) => cut < script.trimEnd().length))) {
    const done = box.go(env, { text: script.slice(0, end) });
    const what = `cut after ${end} letters: ${JSON.stringify(script.slice(end - 30, end))}`;
    assert.equal(done.out, "", what);
    assert.deepEqual(box.requests(), [], what);
    box.clean(what);
  }
  // The whole of it, without its last line end, does what it is for.
  succeeded(box, box.go(env, { text: script.trimEnd() }), "1.0.0");
});

for (const [client, mark] of [
  ["curl", "-A LEMON"],
  ["wget", "-U LEMON"],
])
  test(`with ${client} alone, three requests go out under the name LEMON`, (t) => {
    const box = start(t);
    box.publish([{ version: "1.0.0" }]);
    const stand = client === "curl" ? CURL : wget(box);
    const done = box.go({ PATH: programs(box, PROGRAMS, { [client]: stand }) });
    succeeded(box, done, "1.0.0");
    const files = box.env.LEMON_GET_FILES + "/v1.0.0/" + archive("1.0.0");
    assert.deepEqual(
      box.requests().map((request) => request.split(" ").at(-1)),
      [box.env.LEMON_GET_RELEASES, files + ".sha256", files],
    );
    for (const request of box.requests()) assert.ok(request.includes(mark), request);
  });

test("the script asks the public repository where the app looks", () => {
  assert.ok(script.includes(`\${LEMON_GET_RELEASES:-${PLACES.releases}}`));
  assert.ok(script.includes(`\${LEMON_GET_FILES:-${PLACES.site}/download}`));
});

/** Stands where LEMON would be installed, and writes down how it was started. */
const APP = `#!/bin/sh
read -r pid name state parent group session rest </proc/$$/stat
printf '%s\\n' "$$" "$session" "$(readlink /proc/$$/fd/0)" "$(readlink /proc/$$/fd/1)" \\
  "$(readlink /proc/$$/fd/2)" >"$LEMONADE_TEST_NOTES/started.new"
mv "$LEMONADE_TEST_NOTES/started.new" "$LEMONADE_TEST_NOTES/started"
`;

test("LEMON starts apart from the terminal where a desktop is there", async (t) => {
  const box = start(t);
  box.publish([{ version: "1.0.0" }]);
  const folder = join(box.home, ".local", "opt", "lemonade");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "lemonade-app"), APP);
  chmodSync(join(folder, "lemonade-app"), 0o755);
  const note = join(box.folder, "notes", "started");
  for (const [env, starts] of [
    [{ DISPLAY: ":0" }, true],
    [{ WAYLAND_DISPLAY: "wayland-0" }, true],
    [{}, false],
    [{ DISPLAY: ":0", LEMON_GET_START: "off" }, false],
  ]) {
    rmSync(note, { force: true });
    const done = box.go({ LEMON_GET_START: "", ...env });
    assert.equal(done.code, 0, done.all);
    assert.equal(done.err, "");
    if (!starts) {
      await delay(500);
      assert.ok(!existsSync(note), JSON.stringify(env));
      continue;
    }
    await until(() => existsSync(note), "LEMON is started");
    const [pid, session, ...streams] = read(note);
    // A session of its own, which closing the terminal does not end.
    assert.equal(session, pid);
    assert.deepEqual(streams, ["/dev/null", "/dev/null", "/dev/null"]);
  }
  assert.deepEqual(readdirSync(box.temporary), []);
});
