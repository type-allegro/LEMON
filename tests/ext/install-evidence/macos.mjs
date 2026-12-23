// B25/macos.md: what this machine proves about LEMON on macOS, each line from a command run now, and
// the part that waits for a Mac with its resume point (docs/extension.md section 20.2).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Commands, commandBlock, filesBelow, repo, scrubber, table, vsixLine } from "./editor.mjs";

const TARGETS = ["darwin-arm64", "darwin-x64"];

/** The first bytes of a program file or library of Linux, macOS or Windows. */
const NATIVE = [
  [0x7f, 0x45, 0x4c, 0x46],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  [0x4d, 0x5a],
];

/** The lines of the host's source that only a macOS build compiles. */
function macOnlyCode() {
  const src = join(repo, "host", "src");
  const out = [];
  for (const rel of filesBelow(src).filter((f) => f.endsWith(".rs"))) {
    readFileSync(join(src, rel), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*#\[cfg\(target_os = "macos"\)\]/.test(line))
          out.push("host/src/" + rel + ":" + (i + 1));
      });
  }
  return out;
}

/** The unit tests of the extension that name macOS. */
function macTests() {
  const src = join(repo, "extension", "src");
  return filesBelow(src)
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => /"darwin"|macOS/.test(readFileSync(join(src, f), "utf8")))
    .map((f) => "extension/src/" + f);
}

export async function macosState({ vsix, out, log }) {
  const began = new Date();
  const temp = mkdtempSync(join(tmpdir(), "lm-"));
  const scrub = scrubber([
    [repo, "."],
    [temp, "<tmp>"],
    [homedir(), "~"],
  ]);
  const commands = new Commands(scrub);
  const checks = [];
  const check = (what, ok, detail) => {
    checks.push([what, ok ? "yes" : "NO", detail]);
    log((ok ? "ok   " : "FAIL ") + what + ": " + scrub(detail));
  };
  try {
    const refusals = TARGETS.map((target) =>
      commands.run(
        process.execPath,
        [join(repo, "scripts", "package-extension.mjs"), "--target", target],
        { cwd: repo, ok: [1], shown: "node scripts/package-extension.mjs --target " + target },
      ),
    );
    check(
      "both macOS targets are known and are refused here, before anything is built",
      refusals.every((r) => r.output.includes("must be built on that system")),
      refusals[0].output,
    );

    const native = [];
    for (const [name, entry] of vsix.model.files) {
      const head = entry.read().subarray(0, 4);
      if (NATIVE.some((magic) => magic.every((byte, i) => head[i] === byte))) native.push(name);
    }
    check(
      "the host is the only machine code in the VSIX: the other files are the same for every system",
      native.length === 1 && native[0] === "extension/bin/" + vsix.target + "/lemon-host",
      native.join(", ") + ", 1 of " + vsix.model.files.size + " files",
    );

    const tests = macTests();
    const report = join(temp, "vitest.json");
    commands.run(
      process.execPath,
      [
        join(repo, "node_modules", "vitest", "vitest.mjs"),
        "run",
        ...tests,
        "--reporter=json",
        "--outputFile=" + report,
      ],
      { cwd: repo, shown: "npx vitest run " + tests.join(" ") + " --reporter=json" },
    );
    const results = JSON.parse(readFileSync(report, "utf8"));
    check(
      "the extension's unit test files that hold the macOS cases pass: its paths, binary names, keys, start of the host and Connect",
      results.success && results.numPassedTests === results.numTotalTests,
      results.numPassedTests +
        " of " +
        results.numTotalTests +
        " tests in " +
        tests.length +
        " files; the macOS cases take the system as an argument and run on this Linux machine",
    );

    const rustup = join(homedir(), ".cargo", "bin", "rustup");
    const installed = existsSync(rustup)
      ? commands.run(rustup, ["target", "list", "--installed"], {
          shown: "rustup target list --installed",
        }).stdout
      : "";
    const sdk = readdirSync("/").includes("Library") || Boolean(process.env.SDKROOT);
    const macCode = macOnlyCode();
    const canBuild = /apple-darwin/.test(installed) && sdk;

    const built = [];
    try {
      const folder = join(repo, "out");
      built.push(...readdirSync(folder).filter((f) => /-darwin-(arm64|x64)\.vsix$/.test(f)));
    } catch {
      // No out folder.
    }
    const text = [
      "# B25: macOS",
      "",
      "Contract: docs/extension.md section 20.2. Date: " +
        began.toISOString() +
        ". Written by `node tests/ext/install-evidence.mjs` on " +
        process.platform +
        " " +
        process.arch +
        ", commit `" +
        vsix.head +
        "`.",
      "",
      "## State: BLOCKED",
      "",
      built.length
        ? "macOS VSIX files in out/: " + built.join(", ") + ". Installing them waits for a Mac."
        : "No macOS VSIX exists. Blocker: needs a Mac with Xcode command line tools and a Rust toolchain.",
      "",
      "## What this machine proves",
      "",
      "- VSIX used for the comparison: " + vsixLine(vsix),
      "",
      table(
        ["Fact", "Holds", "Seen"],
        checks.map(([a, b, c]) => [a, b, scrub(c)]),
      ),
      "",
      "## What it does not prove",
      "",
      "- That the host compiles for macOS. " +
        (canBuild
          ? "An Apple target and SDK are here, but this command does not build with them."
          : "This machine has no Apple Rust target (installed: " +
            (installed.trim().split("\n").join(", ") || "none") +
            ") and no Apple SDK."),
      "- That the code only a macOS build compiles works: " +
        (macCode.length ? macCode.map((m) => "`" + m + "`").join(", ") : "none") +
        ". It has never been compiled here.",
      "- That the extension activates, the window opens, or a session is recorded on a Mac.",
      "- Whether macOS lets the host of a downloaded VSIX run without an Apple signature.",
      "",
      "## Resume point",
      "",
      "What a person must bring:",
      "",
      "- A Mac with Xcode command line tools (`xcode-select --install`), a Rust toolchain, Node.js and VS Code. `package-extension.mjs` builds only the target of the Mac it runs on: `darwin-arm64` on Apple silicon, `darwin-x64` on an Intel Mac.",
      "- On that Mac, their login of Claude Code or Codex for the recorded session.",
      "",
      "Then, on the Mac, at the commit under test:",
      "",
      "```sh",
      "npm ci --ignore-scripts --no-audit --no-fund",
      "node scripts/package-extension.mjs --target darwin-arm64   # on Apple silicon",
      "node scripts/package-extension.mjs --target darwin-x64     # on an Intel Mac",
      "code --install-extension out/lemon-vscode-" + vsix.version + "-<target>.vsix",
      "```",
      "",
      "One Mac makes one of the two packages. The other stays BLOCKED until a Mac of the other kind, or a second run on one, has made it.",
      "",
      "Open a small git repository, run LEMON: Connect Claude Code (or Codex), start one task in the window and one session in a terminal, and record both here with a frame of the window.",
      "",
      "## Commands",
      "",
      commandBlock(commands.list),
    ].join("\n");
    mkdirSync(join(out, "B25"), { recursive: true });
    writeFileSync(join(out, "B25", "macos.md"), text + "\n");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return { ok: checks.every((c) => c[1] === "yes"), files: ["B25/macos.md"] };
}
