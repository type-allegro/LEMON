// The package of a newer version on its way to this computer: got, checked and unpacked in a folder of
// its own (docs/desktop.md section 18.6).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isFields } from "../settings/settings.ts";
import { BUILD_FILE, isFile } from "./installed.ts";
import type { Release } from "./release.ts";
import { Failure, coded } from "./words.ts";

export const NOT_GOT = coded(
  "update.failed.get",
  "The package could not be downloaded. Check the network connection and try again.",
);
export const NOT_SAVED = coded(
  "update.failed.save",
  "The package could not be saved. Check the free space on the disk and try again.",
);
export const WRONG = coded(
  "update.failed.wrong",
  "The package does not have the SHA-256 that the release names, so it was deleted. Try again.",
);
export const NOT_WHOLE = coded(
  "update.failed.unpack",
  "The package could not be unpacked, or a file is missing in it. Nothing was changed.",
);

/** Asks for an address. Rejects when there is no answer, and also when the answer is no. */
export type Get = (address: string) => Promise<Response>;

/** Such a file has one line. */
const SUM_BYTES = 1024;

/** The pieces of an answer, none of them beyond `most` bytes. Rejects when it is cut off or longer. */
async function* piecesOf(response: Response, most: number): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return;
  try {
    for (let got = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return;
      got += value.length;
      if (got > most) throw new Error(`The answer is longer than ${most} bytes.`);
      yield value;
    }
  } finally {
    // One that is not read to its end is not waited for.
    void reader.cancel().catch(() => undefined);
  }
}

export async function textOf(response: Response, most: number): Promise<string> {
  const pieces: Uint8Array[] = [];
  for await (const piece of piecesOf(response, most)) pieces.push(piece);
  return Buffer.concat(pieces).toString("utf8");
}

/** The digest that a `.sha256` names for this file, as scripts/package/common.mjs writes it. */
const digestIn = (text: string, file: string): string | null => {
  const [, digest, name] = /^([0-9a-f]{64}) {2}(\S+)\r?\n?$/.exec(text) ?? [];
  return digest !== undefined && name === file ? digest : null;
};

async function digestOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const piece of createReadStream(path)) hash.update(piece as Buffer);
  return hash.digest("hex");
}

/** Whether the package in `folder` is the one of the SHA-256 beside it. */
async function isRight(folder: string, { file }: Release): Promise<boolean> {
  const path = join(folder, file);
  const digest = digestIn(await readFile(`${path}.sha256`, "utf8"), file);
  return digest !== null && digest === (await digestOf(path));
}

const isThere = async (folder: string, release: Release): Promise<boolean> => {
  try {
    const { size } = await stat(join(folder, release.file));
    return size === release.size && (await isRight(folder, release));
  } catch {
    return false;
  }
};

export interface Getting {
  release: Release;
  /** The folder of the update. Whatever else is in it goes. */
  folder: string;
  /** Where the files of the releases are. */
  site: string;
  get: Get;
  /** How many bytes of the package are there. */
  told: (got: number) => void;
}

/** What rejects here came from the network. What the disk refuses is told by whoever calls. */
const fromNetwork = <T>(answer: Promise<T>): Promise<T> =>
  answer.catch((error: unknown) => {
    throw new Failure(NOT_GOT, error);
  });

/** Gets the package and its SHA-256, unless both are there and right. */
export async function getPackage({ release, folder, site, get, told }: Getting): Promise<void> {
  if (await isThere(folder, release)) return told(release.size);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const address = `${site}/download/${release.tag}/${release.file}`;
  const path = join(folder, release.file);
  const sum = await fromNetwork(get(`${address}.sha256`).then((it) => textOf(it, SUM_BYTES)));
  if (digestIn(sum, release.file) === null) throw new Failure(NOT_GOT);
  await writeFile(`${path}.sha256`, sum);

  const pieces = piecesOf(await fromNetwork(get(address)), release.size);
  // Under its own name stands only a package that came to its end.
  const file = await open(`${path}.part`, "w", 0o600);
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await fromNetwork(pieces.next());
      if (done) break;
      await file.writeFile(value);
      told((got += value.length));
    }
  } finally {
    await file.close();
    await pieces.return(undefined);
  }
  if (got !== release.size) throw new Failure(NOT_GOT);
  await rename(`${path}.part`, path);
}

export async function checkPackage(folder: string, release: Release): Promise<void> {
  if (!(await isRight(folder, release))) throw new Failure(WRONG);
}

/** Runs a program to its end. Rejects when it does not end well. */
export type Run = (program: string, args: readonly string[]) => Promise<unknown>;

/** Unpacks the package of Linux. Returns its `install.sh`. */
export async function unpack(folder: string, release: Release, run: Run): Promise<string> {
  const into = join(folder, "unpacked");
  await rm(into, { recursive: true, force: true });
  await mkdir(into);
  const top = join(into, release.file.replace(/\.tar\.gz$/, ""));
  const installer = join(top, "install.sh");
  try {
    await run("tar", ["-xzf", join(folder, release.file), "-C", into]);
    const about: unknown = JSON.parse(await readFile(join(top, BUILD_FILE), "utf8"));
    const isAlone = (await readdir(dirname(top))).length === 1;
    const isRelease = isFields(about) && about.version === release.version;
    if (isAlone && isRelease && (await isFile(installer))) return installer;
  } catch (error) {
    throw new Failure(NOT_WHOLE, error);
  }
  throw new Failure(NOT_WHOLE);
}
