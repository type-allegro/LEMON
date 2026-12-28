// The data folder of the window (docs/desktop.md section 2.2).
import { accessSync, constants, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveRoot } from "../host/paths.ts";

export interface DataFolder {
  /** Empty when nothing says where it is. */
  root: string;
  /** Why it cannot be used. */
  problem: string | null;
}

/** Where it is. With `make` it is made when it is not there, and has to be writable. */
export function dataFolder(make: boolean): DataFolder {
  let root = "";
  try {
    root = resolveRoot({ env: process.env, platform: process.platform, home: homedir() });
    if (make) {
      mkdirSync(join(root, "app"), { recursive: true, mode: 0o700 });
      accessSync(join(root, "app"), constants.R_OK | constants.W_OK);
    }
    return { root, problem: null };
  } catch (error) {
    return { root, problem: error instanceof Error ? error.message : String(error) };
  }
}
