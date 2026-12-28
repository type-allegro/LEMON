// One part of a run, in a process of its own: which program and which host are tested is chosen when
// the helpers of the tests are loaded. scripts/gallery.mjs starts it and is told of every picture.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compare } from "../ui/compare.ts";
import { openDrafts } from "./drafts.mjs";
import { STATES } from "./states.mjs";

const { host, names, languages, themes, sizes, controls, folder, version } = JSON.parse(
  process.argv[2],
);
const told = (what) => new Promise((done) => process.send(what, done));

// Playwright waits for several lines of a program at once and hears the answer of one. When the program
// ends before all of them, the others would end this process, and its box would stay behind.
process.on("unhandledRejection", (error) => {
  if (error?.message !== "Process failed to launch!") throw error;
});

const states = STATES.filter((state) => state.host === host && names.includes(state.name));
/** They are compared when the program is gone: a state that passes does not wait. */
const taken = [];
const failures = [];
const take = (picture) => {
  taken.push(picture);
  const { name, size, language, theme } = picture;
  void told({ step: [name, size, language, theme].filter(Boolean).join(" ") });
};
const failed = ({ png, ...failure }) => {
  if (png) {
    failure.file = `${failure.name}-failed.png`;
    writeFileSync(join(folder, failure.file), png);
  }
  failures.push(told({ failure }));
};

const drafts = await openDrafts();
const { lab } = drafts;
try {
  if (host === "played") {
    const { takePlayed } = await import("./window.mjs");
    const shots = states.map(({ shot }) => shot);
    const what = { shots, languages, themes, version, lab, sizes, controls };
    await takePlayed(what, take, failed);
  } else {
    const { takeReal } = await import("./real.mjs");
    await takeReal({ names, languages, themes, lab }, take, failed);
  }
  await Promise.all(failures);

  for (const { png, ...picture } of taken) {
    const { name, language, theme, size } = picture;
    if (size !== undefined) {
      // No draft shows it in this size.
      const file = `${name}-${size}-${language}-${theme}.png`;
      writeFileSync(join(folder, file), png);
      await told({ picture: { ...picture, file } });
      continue;
    }
    const { draft } = states.find((state) => state.name === name);
    const shown = drafts.beside({ screenshot: async () => png });
    const made = await compare(shown, { name, draft }, language, theme);
    const file = `${name}-${language}-${theme}`;
    writeFileSync(join(folder, `${file}.png`), made.beside);
    writeFileSync(join(folder, `${file}-difference.png`), made.difference);
    const { share, sizes } = made;
    const files = { file: `${file}.png`, difference: `${file}-difference.png` };
    await told({ picture: { ...picture, share, sizes, ...files } });
  }
} finally {
  await drafts.close();
}
process.exit(0);
