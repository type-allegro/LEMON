// The README screenshots of the extension (docs/extension.md section 24.2) are taken from the
// screenshots of the e2e suite: `LEMON_EXT_SHOTS=<folder> node tests/ext/vscode.mjs --readme-shots`
// runs the suites, then copies the frames named below into extension/media/screenshots, cropped
// to the workbench (the harness's own title bar, "[Extension Development Host]", is cut off),
// and refuses a frame that is missing, the wrong size or blank. A person opens each result before
// it ships: a check of pixels cannot tell a loading page from a finished one.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** The window of the e2e suite and its title bar, in pixels (Xvfb screen of tests/ext/vscode.mjs). */
export const FRAME = { width: 1600, height: 1000, titleBar: 36 };
const WORKBENCH = `${FRAME.width}x${FRAME.height - FRAME.titleBar}+0+${FRAME.titleBar}`;

/**
 * README name -> the suite's frame it comes from (English; the Korean copy is the same frame with
 * `-ko`) and the crop of it. The approval card is part of the live session screen, so its image
 * is that frame cropped to the end of the timeline, the card and the composer. The Run is the one
 * that was applied (every stage done), and the remote screen is the desktop session with its
 * approval card while desktop answers, from the scene suite whose list holds only that scene.
 */
export const README_SHOTS = {
  window: { frame: "session-live-dark", crop: WORKBENCH },
  map: { frame: "map-modules-dark", crop: WORKBENCH },
  approval: { frame: "session-live-dark", crop: "910x335+330+597" },
  run: { frame: "run-apply-dark", crop: WORKBENCH },
  changes: { frame: "changes-session-dark", crop: WORKBENCH },
  remote: { frame: "remote-desktop-card-dark", crop: WORKBENCH },
};

/** The fewest distinct colors a frame of a real screen has; a blank or loading page has far fewer. */
export const MIN_COLORS = 2000;

function magick(...args) {
  const run = spawnSync("convert", args, { encoding: "utf8" });
  if (run.status !== 0)
    throw new Error("convert " + args.join(" ") + ": " + (run.stderr || run.error));
}
function identify(file) {
  const run = spawnSync("identify", ["-format", "%w %h %k", file], { encoding: "utf8" });
  if (run.status !== 0) throw new Error("identify " + file + ": " + (run.stderr || run.error));
  const [width, height, colors] = run.stdout.trim().split(" ").map(Number);
  return { width, height, colors };
}

/**
 * Makes `<to>/<name>.png` and `<to>/<name>-ko.png` of every README screenshot from `<from>`.
 * Returns { taken, missing, refused }: the file names written, the frames the suite did not
 * produce, and the frames it produced that look blank or have the wrong size.
 */
export function curateReadmeShots(from, to) {
  mkdirSync(to, { recursive: true });
  const taken = [];
  const missing = [];
  const refused = [];
  for (const [name, { frame, crop }] of Object.entries(README_SHOTS)) {
    for (const [suffix, language] of [
      ["", "en"],
      ["-ko", "ko"],
    ]) {
      const source = join(from, `${frame}-${language}.png`);
      const target = join(to, `${name}${suffix}.png`);
      if (!existsSync(source)) {
        missing.push(`${name}${suffix}.png (the suite wrote no ${frame}-${language}.png)`);
        continue;
      }
      const frameInfo = identify(source);
      if (frameInfo.width !== FRAME.width || frameInfo.height !== FRAME.height) {
        refused.push(
          `${name}${suffix}.png: ${frame}-${language}.png is ${frameInfo.width} x ${frameInfo.height}, not ${FRAME.width} x ${FRAME.height}`,
        );
        continue;
      }
      magick(source, "-crop", crop, "+repage", target);
      const made = identify(target);
      if (made.colors < MIN_COLORS) {
        refused.push(`${name}${suffix}.png has ${made.colors} colors: a blank or loading frame`);
        continue;
      }
      taken.push(
        `${name}${suffix}.png (${made.width} x ${made.height}, ${made.colors} colors, from ${frame}-${language}.png)`,
      );
    }
  }
  return { taken, missing, refused };
}
