// The releases of LEMON as the service of the public repository tells them, and which of them is a
// newer version for this system (docs/desktop.md section 18.6). Pure. Only the version, the tag and
// the size of a package are taken from the answer, each in the form it must have: the names of the
// files and every address are made from them here.
import { compareVersions } from "../host/version.ts";
import type { Platform } from "../host/paths.ts";
import { isFields } from "../settings/settings.ts";

export interface Release {
  version: string;
  tag: string;
  /** The name of the package. Its SHA-256 stands in `<file>.sha256`. */
  file: string;
  /** Of the package, in bytes. */
  size: number;
}

/** How scripts/package.mjs ends the name of the package of a system. */
const ENDINGS: Readonly<Record<string, string>> = {
  "linux x64": "linux-x64.tar.gz",
  "win32 x64": "windows-x64-setup.exe",
  "darwin arm64": "macos-arm64.dmg",
  "darwin x64": "macos-x64.dmg",
};
export const endingOf = (platform: Platform, arch: string): string | null =>
  ENDINGS[`${platform} ${arch}`] ?? null;

/** A semantic version without a build part, which the service would not keep in the name of a file. */
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;
const TAG = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
/** No version, tag or package of LEMON is larger. */
const LONGEST = 100;
const LARGEST = 2 * 1024 ** 3;

const fits = (value: unknown, form: RegExp): value is string =>
  typeof value === "string" && value.length <= LONGEST && form.test(value);

/** The release with these values, null when one of them has not the form it must have. */
export function releaseOf(
  { version, tag, size }: Record<string, unknown>,
  ending: string,
): Release | null {
  if (!fits(version, VERSION) || !fits(tag, TAG)) return null;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > LARGEST)
    return null;
  return { version, tag, file: `lemonade-${version}-${ending}`, size };
}

const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isFields) : [];

/** The packages with this ending in one release: those whose SHA-256 is there too. */
function packagesIn(release: Record<string, unknown>, ending: string): Release[] {
  const files = listOf(release.assets);
  return files.flatMap(({ name, size }) => {
    if (typeof name !== "string") return [];
    const version = name.slice("lemonade-".length, -`-${ending}`.length);
    const found = releaseOf({ version, tag: release.tag_name, size }, ending);
    const isWhole = found?.file === name && files.some((file) => file.name === `${name}.sha256`);
    return found && isWhole ? [found] : [];
  });
}

/** The newest package with this ending above the version `own`. The order of the answer says nothing. */
export function newest(answer: unknown, own: string, ending: string): Release | null {
  return listOf(answer)
    .filter(({ draft }) => draft !== true)
    .flatMap((release) => packagesIn(release, ending))
    .filter(({ version }) => compareVersions(version, own) > 0)
    .reduce<Release | null>(
      (best, one) => (best && compareVersions(best.version, one.version) >= 0 ? best : one),
      null,
    );
}
