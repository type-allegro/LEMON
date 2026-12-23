// B23/windsurf.md: whether Windsurf is installed on this computer (docs/extension.md section 20.1).
// Nothing is started or changed. A Windsurf that is found makes the run fail: its installation check
// is then due, and nobody can pass it over.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { Commands, commandBlock, scrubber, table } from "../install-evidence/editor.mjs";

/** Where Windsurf's own installers and packages put it, as a person writes the place. */
const PLACES = {
  linux: [
    "/usr/bin/windsurf",
    "/usr/share/windsurf",
    "/opt/windsurf",
    "/opt/Windsurf",
    "/snap/bin/windsurf",
    "~/.local/bin/windsurf",
    "~/.local/share/windsurf",
  ],
  win32: ["%LOCALAPPDATA%\\Programs\\Windsurf", "%ProgramFiles%\\Windsurf"],
};
const SYSTEMS = { linux: "Linux", win32: "Windows" };

/** The two looks of a system: the PATH, then the places, one line "found" or "absent" for each. */
function looks(places) {
  if (process.platform === "win32") {
    const list = places.map((p) => "'" + p + "'").join(", ");
    return [
      ["powershell", "(Get-Command windsurf -All -ErrorAction SilentlyContinue).Source"],
      [
        "powershell",
        "foreach ($p in " +
          list +
          ") { if (Test-Path ([Environment]::ExpandEnvironmentVariables($p))) { 'found   ' + $p } else { 'absent  ' + $p } }",
      ],
    ].map(([program, script]) => [program, ["-NoProfile", "-Command", script]]);
  }
  return [
    ["sh", ["-c", "command -v windsurf"]],
    [
      "sh",
      [
        "-c",
        "for p in " +
          places.join(" ") +
          '; do if [ -e "$p" ]; then echo "found   $p"; else echo "absent  $p"; fi; done',
      ],
    ],
  ];
}

/** Looks for Windsurf and writes B23/windsurf.md. Resolves with whether the item holds. */
export function windsurfCheck({ out, log }) {
  const places = PLACES[process.platform];
  const scrub = scrubber([[homedir(), "~"]]);
  const commands = new Commands(scrub);
  const [onPath, inPlaces] = looks(places).map(([program, args]) =>
    // "command -v" and Get-Command end with an error code when they find nothing.
    commands.run(program, args, {
      shown: program + " " + args.slice(0, -1).join(" ") + " " + JSON.stringify(args.at(-1)),
      ok: [0, 1, 127],
    }),
  );
  const lines = scrub(inPlaces.stdout).split(/\r?\n/).filter(Boolean);
  if (lines.length !== places.length)
    throw new Error("The look for Windsurf did not answer for every place: " + inPlaces.output);
  const found = [
    ...scrub(onPath.stdout).split(/\r?\n/).filter(Boolean),
    ...lines.filter((line) => line.startsWith("found")).map((line) => line.slice(8)),
  ];
  const ok = found.length === 0;
  log(
    ok
      ? "ok   Windsurf is not installed on this computer: B23/windsurf.md records the look"
      : "FAIL Windsurf is installed (" +
          found.join(", ") +
          "): the installation check of section 20.1 is due",
  );
  const text = [
    "# B23: LEMON in Windsurf",
    "",
    "Contract: docs/extension.md section 20.1. Date: " +
      new Date().toISOString() +
      ". Written by `node tests/ext/cursor-editor.mjs`.",
    "",
    "This computer: " +
      SYSTEMS[process.platform] +
      " " +
      process.arch +
      ", " +
      (process.platform === "win32" ? "version " : "kernel ") +
      release() +
      ".",
    "",
    ok
      ? "**Windsurf is not installed on this computer.** Section 20.1 asks for the installation check only where it is; nothing was installed for it. When a Windsurf is found, this command fails until the check is done."
      : "**Windsurf is installed on this computer (" +
        found.map((f) => "`" + f + "`").join(", ") +
        "), and its installation check is due:** the steps of Cursor with `windsurf --install-extension` (section 20.1).",
    "",
    table(
      ["Where", "Windsurf"],
      [
        ["the PATH", onPath.stdout.trim() ? "found" : "absent"],
        ...lines.map((line) => ["`" + line.slice(8) + "`", line.slice(0, 6).trim()]),
      ],
    ),
    "",
    "## Commands",
    "",
    commandBlock(commands.list),
    "",
  ].join("\n");
  mkdirSync(join(out, "B23"), { recursive: true });
  writeFileSync(join(out, "B23", "windsurf.md"), text);
  return { ok, files: ["B23/windsurf.md"] };
}
