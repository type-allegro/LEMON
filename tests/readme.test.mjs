// The README the VSIX carries (docs/extension.md section 24.2): without the pictures that need the
// repository address until there is one, and as it is written once there is.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { imagesOf } from "../scripts/check-listing.mjs";
import { readmeForVsce, withoutPictures } from "../scripts/packed-readme.mjs";

const lines = (...all) => all.join("\n") + "\n";

test("a picture line between two headings goes with the empty line it leaves", () => {
  const got = withoutPictures(
    lines("# Title", "", "![Window](media/window.png)", "", "## Next", "", "Words."),
  );
  assert.deepEqual(got, { text: lines("# Title", "", "## Next", "", "Words."), count: 1 });
});

test("several picture lines after each other, at the start and at the end leave no gap", () => {
  const got = withoutPictures(
    lines(
      "![0](a.png)",
      "",
      "Korean part.",
      "",
      "![창](media/window-ko.png)",
      "",
      "![맵](media/map-ko.png)",
      "",
      "### 제거하기",
      "",
      "Words.",
      "",
      "![end](z.png)",
    ),
  );
  assert.deepEqual(got, {
    text: lines("Korean part.", "", "### 제거하기", "", "Words."),
    count: 4,
  });
});

test("a picture inside a paragraph goes, and its sentence keeps its words", () => {
  const got = withoutPictures(
    lines(
      'The button ![play](media/play.png "Play") starts it.',
      "It ends here ![stop](media/stop.png).",
      "![mark](media/mark.png) First word.",
      "A line before",
      "![alone](media/alone.png)",
      "and one after.",
    ),
  );
  assert.deepEqual(got, {
    text: lines(
      "The button starts it.",
      "It ends here.",
      "First word.",
      "A line before",
      "and one after.",
    ),
    count: 4,
  });
});

test("an <img>, on its own or over several lines, goes with the tags that held it alone", () => {
  const got = withoutPictures(
    lines(
      "Before.",
      "",
      '<p align="center"><img src="media/a.png" width="400"></p>',
      "",
      "<img",
      '  src="media/b.png"',
      ">",
      "",
      "[![linked](media/c.png)](https://example.invalid/page)",
      "",
      'After <img src="media/d.png" alt="d"> it.',
    ),
  );
  assert.deepEqual(got, { text: lines("Before.", "", "After it."), count: 4 });
});

test("code, and a picture with an address of its own, stay", () => {
  const text = lines(
    "Write `![x](media/x.png)` for a picture.",
    "",
    "```md",
    "![x](media/x.png)",
    "",
    "",
    '<img src="media/x.png">',
    "```",
    "",
    "![badge](https://example.invalid/badge.png)",
    "",
    '<img src="https://example.invalid/wide.png">',
  );
  assert.deepEqual(withoutPictures(text), { text, count: 0 });
  // The same with a picture that goes: the code around it stays to the letter.
  const more = withoutPictures(text + "\n![y](media/y.png)\n");
  assert.deepEqual(more, { text, count: 1 });
});

test("without a repository vsce gets a README without pictures, and the source README stays", () => {
  const folder = mkdtempSync(join(tmpdir(), "lemon-readme-"));
  try {
    const source = readFileSync("extension/README.md", "utf8");
    writeFileSync(join(folder, "README.md"), source);
    const pictures = imagesOf(source).length;
    assert.ok(pictures > 0, "the README has pictures");
    const readme = readmeForVsce(folder, { name: "x" });
    const at = readme.args.indexOf("--readme-path");
    const packed = readFileSync(join(folder, readme.args[at + 1]), "utf8");
    assert.deepEqual(imagesOf(packed), []);
    assert.doesNotMatch(packed, /\n\n\n/, "no gap is left");
    // Every other line is there, in its order: both languages, all sections.
    const kept = (text) => text.split("\n").filter((l) => l.trim() && !/^!\[/.test(l));
    assert.deepEqual(kept(packed), kept(source));
    assert.equal(
      readme.note,
      "README packed without its " +
        pictures +
        " pictures: they need the repository address (section 24.2)",
    );
    assert.equal(readFileSync(join(folder, "README.md"), "utf8"), source);
    readme.done();
    assert.ok(!existsSync(join(folder, readme.args[at + 1])), "the file is taken away again");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("with a repository the README is packed as it is, with the repository's address", () => {
  const folder = mkdtempSync(join(tmpdir(), "lemon-readme-"));
  try {
    mkdirSync(join(folder, "media"));
    writeFileSync(join(folder, "README.md"), "![x](media/x.png)\n");
    const readme = readmeForVsce(folder, { repository: "https://github.com/someone/sample" });
    assert.deepEqual(readme.args, [
      "--baseContentUrl",
      "https://github.com/someone/sample/blob/HEAD/extension",
      "--baseImagesUrl",
      "https://github.com/someone/sample/raw/HEAD/extension",
    ]);
    assert.equal(readme.note, null);
    readme.done();
    assert.ok(!existsSync(join(folder, "out")), "nothing is written");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
