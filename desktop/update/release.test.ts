import { describe, expect, it } from "vitest";
import { endingOf, newest, releaseOf } from "./release.ts";

const LINUX = "linux-x64.tar.gz";

/** A release as the service tells it, with these files. */
const told = (tag: string, files: readonly string[], more: object = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: true,
  assets: files.map((name) => ({ name, size: 1_000 })),
  ...more,
});
const linux = (version: string, more: object = {}) =>
  told(
    `v${version}`,
    [`lemonade-${version}-${LINUX}`, `lemonade-${version}-${LINUX}.sha256`],
    more,
  );
const versionOf = (releases: unknown, own: string, ending = LINUX) =>
  newest(releases, own, ending)?.version ?? null;

describe("the newest release", () => {
  it("is above the own version by the order of semantic versions, with pre-releases", () => {
    const order = [
      "0.1.0-beta.0",
      "0.1.0-beta.1",
      "0.1.0-beta.10",
      "0.1.0",
      "0.2.0-alpha",
      "0.10.0",
    ];
    // The service tells the one made last first, which a repair of an older version can be.
    const all = [order[3], order[0], order[5], order[2], order[4], order[1]].map((v) => linux(v!));
    order.forEach((own, at) => {
      const upTo = all.filter(({ tag_name }) => order.indexOf(tag_name.slice(1)) <= at + 1);
      expect(versionOf(upTo, own), own).toBe(order[at + 1] ?? null);
      expect(versionOf(all, own), own).toBe(at === 5 ? null : "0.10.0");
    });
  });

  it("has the package of this system with its SHA-256, by their names", () => {
    const windows = "windows-x64-setup.exe";
    const both = told("v0.2.0", [
      `lemonade-0.2.0-${LINUX}`,
      `lemonade-0.2.0-${LINUX}.sha256`,
      `lemonade-0.2.0-${windows}`,
      `lemonade-0.2.0-${windows}.sha256`,
    ]);
    expect(newest([both], "0.1.0", LINUX)).toEqual({
      version: "0.2.0",
      tag: "v0.2.0",
      file: `lemonade-0.2.0-${LINUX}`,
      size: 1_000,
    });
    expect(newest([both], "0.1.0", windows)?.file).toBe(`lemonade-0.2.0-${windows}`);
    expect(versionOf([both], "0.1.0", "macos-arm64.dmg")).toBeNull();
    // The next one below it that has both files counts.
    const half = told("v0.3.0", [`lemonade-0.3.0-${LINUX}`]);
    const others = told("v0.4.0", ["lemon-vscode-0.4.0.vsix", "lemon-vscode-0.4.0.vsix.sha256"]);
    expect(versionOf([others, half, both], "0.1.0")).toBe("0.2.0");
    expect(versionOf([others, half], "0.1.0")).toBeNull();
  });

  it("is none of a draft, nor of an answer that is something else", () => {
    expect(versionOf([linux("0.2.0", { draft: true })], "0.1.0")).toBeNull();
    for (const answer of [null, "x", {}, { message: "API rate limit exceeded" }, [null, 7, {}]])
      expect(versionOf(answer, "0.1.0")).toBeNull();
    expect(versionOf([linux("0.2.0", { assets: null })], "0.1.0")).toBeNull();
    expect(versionOf([linux("0.2.0", { assets: [null, { name: 7 }] })], "0.1.0")).toBeNull();
  });

  it("has no name that would leave its folder or its address", () => {
    for (const version of [
      "0.2.0/../../x",
      "0.2",
      "v0.2.0",
      "0.2.0-",
      "0.2.0+1",
      "0.2.0-a b",
      "0.2.0-é",
    ])
      expect(versionOf([linux(version, { tag_name: "v0.2.0" })], "0.1.0"), version).toBeNull();
    for (const tag of ["", "../v0.2.0", "v0.2.0/x", "v0.2.0?x", "v0.2.0#x", ".", "..", 7])
      expect(versionOf([linux("0.2.0", { tag_name: tag })], "0.1.0"), String(tag)).toBeNull();
    for (const size of [0, -1, 1.5, "1000", 2 ** 40, undefined])
      expect(releaseOf({ version: "0.2.0", tag: "v0.2.0", size }, LINUX), String(size)).toBeNull();
  });
});

describe("the package of a system", () => {
  it("has the ending that scripts/package.mjs gives it", () => {
    expect(endingOf("linux", "x64")).toBe(LINUX);
    expect(endingOf("win32", "x64")).toBe("windows-x64-setup.exe");
    expect(endingOf("darwin", "arm64")).toBe("macos-arm64.dmg");
    expect(endingOf("darwin", "x64")).toBe("macos-x64.dmg");
    expect(endingOf("linux", "arm64")).toBeNull();
    expect(endingOf("freebsd", "x64")).toBeNull();
  });
});
