// Pairing from the extension (docs/extension.md section 15.1): the extension does the typing of
// docs/remote.md section 2. Each call runs `lemon-host pair … --json` with an argument array and
// no shell, and a refusal is the host's own sentence, said in the person's language. No vscode import.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { hostCommand } from "../client";
import { inWords } from "../refusal";

/** The label of the paired host: always `desktop` (section 15). */
export const DESKTOP = "desktop";
/** The default label of a laptop on the desktop side. */
export const LAPTOP = "laptop";
/** A pasted code: at most 200 characters of letters, digits, white space and `-` (docs/remote.md). */
export const CODE_PATTERN = /^[A-Za-z0-9\s-]{1,200}$/;

/** The refusals of `lemon-host pair` (host/src/pair.rs): its answer is the English sentence alone. */
export const PAIR_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["This is not a LEMON pairing code.", "remote.pairing.notACode"],
  ["This pairing code comes from a different LEMON version.", "remote.pairing.otherVersion"],
  ["The pairing code is incomplete. Copy all of it again.", "remote.pairing.incomplete"],
  ["The pairing code has a typo. Copy it again.", "remote.pairing.typo"],
  [
    "This is this device's own code. Paste the code shown on the other device.",
    "remote.pairing.ownCode",
  ],
  ["The pairing code names an address LEMON does not use.", "remote.pairing.badAddress"],
  [
    "This host code was made for a different device. Make a new code here and paste it on the host again.",
    "remote.pairing.otherDevice",
  ],
  ["This is a client code. Paste it on the host.", "remote.pairing.clientCode"],
  ["This is a host code. Paste it on the client.", "remote.pairing.hostCode"],
  [
    "Choose a private, loopback or tailnet address and a port from 1024.",
    "remote.pairing.badOwnAddress",
  ],
  [
    "LEMON could not choose this computer's address. Give one with --address.",
    "remote.pairing.ownAddress",
  ],
  ["Use a name of 1 to 64 bytes without control characters.", "remote.pairing.badLabel"],
  ["That name looks like a device ID. Choose another name.", "remote.pairing.labelIsId"],
  [
    "A paired device already has that name. Choose another name or use --replace.",
    "remote.pairing.labelTaken",
  ],
  ["This host already has 4 paired clients. Remove one first.", "remote.pairing.clientLimit"],
  ["This client already has 8 paired hosts. Remove one first.", "remote.pairing.hostLimit"],
  ["No paired device has that name.", "remote.pairing.notFound"],
  ["A paired client and a paired host have that name. Use its ID.", "remote.pairing.ambiguous"],
  ["Stop the LEMON host first.", "remote.pairing.hostRunning"],
  ["LEMON could not read or write its pairing files.", "remote.pairing.files"],
]);

/** Why a pairing call failed: the host's sentence. */
export class PairError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairError";
  }
}

export interface PairRunner {
  (args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Runs `lemon-host <args>` and collects its output. */
export function hostRunner(binary: string, execPath?: string): PairRunner {
  return (args) =>
    new Promise((resolve) => {
      const spec = hostCommand(binary, args, execPath);
      execFile(
        spec.command,
        spec.args,
        { env: spec.env, windowsHide: true, timeout: 30_000, encoding: "utf8" },
        (error, stdout, stderr) => {
          // A non-zero exit puts its number in `code`; a program that did not start, a string.
          const raw = (error as { code?: unknown } | null)?.code;
          const code = error ? (typeof raw === "number" ? raw : 1) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
    });
}

async function pairJson<T>(run: PairRunner, args: string[]): Promise<T> {
  const { code, stdout, stderr } = await run(["pair", ...args, "--json"]);
  const line = stdout.trim().split("\n").at(-1) ?? "";
  let parsed: unknown = null;
  try {
    parsed = line ? JSON.parse(line) : null;
  } catch {
    parsed = null;
  }
  if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
    const text = String((parsed as { error: unknown }).error);
    const code = PAIR_REFUSALS.get(text);
    throw new PairError(code ? inWords(code, text) : text);
  }
  if (code !== 0 || parsed === null) {
    throw new PairError(
      stderr.trim() || inWords("remote.pairing.failed", "LEMON could not run the pairing command."),
    );
  }
  return parsed as T;
}

export interface CodeResult {
  code: string;
  fingerprint: string;
  address: string;
  port: number;
}

export interface AddResult {
  role: "client" | "host";
  label: string;
  ref: string;
  fingerprint: string;
  /** For a client code: the `lemonh1…` code to paste on the laptop. */
  code?: string;
}

export interface ListResult {
  self: { fingerprint: string };
  clients: { label: string; ref: string; fingerprint: string; address: string; port: number }[];
  hosts: { label: string; ref: string; fingerprint: string; address: string; port: number }[];
}

/** `pair code --address A [--port P]` on the laptop: the `lemonc1…` code and the fingerprint. */
export function pairCode(
  run: PairRunner,
  root: string,
  address: string,
  port?: number,
): Promise<CodeResult> {
  return pairJson(run, [
    "code",
    "--root",
    root,
    "--address",
    address,
    ...(port === undefined ? [] : ["--port", String(port)]),
  ]);
}

/**
 * `pair add` with the pasted code. On the laptop the label is always `desktop` and a pairing
 * again replaces it (`--expect host --replace`); on desktop it is the laptop's label.
 */
export function pairAdd(
  run: PairRunner,
  root: string,
  options: { name: string; code: string; expect: "host" | "client"; replace?: boolean },
): Promise<AddResult> {
  const code = options.code.trim();
  if (!CODE_PATTERN.test(code))
    return Promise.reject(
      new PairError(inWords("remote.pairing.notACode", "This is not a LEMON pairing code.")),
    );
  return pairJson(run, [
    "add",
    "--root",
    root,
    "--name",
    options.name,
    "--expect",
    options.expect,
    "--code",
    code,
    ...(options.replace ? ["--replace"] : []),
  ]);
}

/** The laptop's half: paste desktop's `lemonh1…` code; the label is `desktop`. */
export function pairDesktop(run: PairRunner, root: string, code: string): Promise<AddResult> {
  return pairAdd(run, root, { name: DESKTOP, code, expect: "host", replace: true });
}

export function pairList(run: PairRunner, root: string): Promise<ListResult> {
  return pairJson(run, ["list", "--root", root]);
}

export function pairRemove(
  run: PairRunner,
  root: string,
  name: string,
): Promise<{ removed: string; label: string }> {
  return pairJson(run, ["remove", "--root", root, "--name", name]);
}

function ipv4(address: string): number[] | null {
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null;
}

/** 0 tailnet (100.64.0.0/10), 1 private, 2 loopback, or null for an address LEMON does not use. */
export function addressRank(address: string): number | null {
  const p = ipv4(address);
  if (!p) return null;
  const [a = 0, b = 0] = p;
  if (a === 100 && b >= 64 && b <= 127) return 0;
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 1;
  if (a === 127) return 2;
  return null;
}

/**
 * The addresses `pair code` may name, tailnet first, then private, then loopback (`hosts.addresses`
 * of docs/remote.md section 4), from the IPv4 addresses of this computer.
 */
export function pairAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const found: { address: string; rank: number }[] = [];
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.family !== "IPv4") continue;
      const rank = addressRank(info.address);
      if (rank !== null && !found.some((f) => f.address === info.address))
        found.push({ address: info.address, rank });
    }
  }
  if (!found.some((f) => f.rank === 2)) found.push({ address: "127.0.0.1", rank: 2 });
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.address);
}

/** A profile in `<root>/hosts/` (docs/remote.md section 1). */
export interface HostProfile {
  ref: string;
  name: string;
  peerKey: string;
  file: string;
}

/**
 * The profile labeled `desktop` (ignoring case) in `<root>/hosts/`, or null. A file that cannot
 * be read is skipped: `client --host` refuses it with its own reason.
 */
export function desktopProfile(root: string): HostProfile | null {
  const folder = join(root, "hosts");
  if (!existsSync(folder)) return null;
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  for (const name of names.sort()) {
    if (!/^h-[0-9a-f]{16}\.json$/.test(name)) continue;
    const file = join(folder, name);
    try {
      const profile = JSON.parse(readFileSync(file, "utf8")) as {
        name?: unknown;
        peerKey?: unknown;
      };
      if (
        typeof profile.name === "string" &&
        typeof profile.peerKey === "string" &&
        profile.name.trim().toLowerCase() === DESKTOP &&
        /^[0-9a-f]{64}$/.test(profile.peerKey)
      )
        return { ref: name.slice(0, -5), name: profile.name, peerKey: profile.peerKey, file };
    } catch {
      continue;
    }
  }
  return null;
}
