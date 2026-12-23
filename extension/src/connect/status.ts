// How a tool stands (docs/extension.md section 4.14, Status): Connected when every member of its
// table is present with the current values, Needs attention when some are present or differ, Not
// connected otherwise.
import { readFile } from "node:fs/promises";
import type { FileSpec, Item } from "./restore";

export type ToolStatus =
  | { state: "connected" }
  | { state: "not-connected" }
  | { state: "needs-attention"; reason: string; reasonKey: string; file: string; items: Item[] };

/** The English reason texts. The extension shows the same texts through its message catalog. */
export const REASONS: Record<string, string> = {
  hooks: "the hooks in {file} are missing or out of date",
  mcp: "the MCP registration in {file} is missing or out of date",
  skill: "the instructions in {file} are missing or changed",
  rule: "the rule in {file} is missing or changed",
  allow: "{file} does not allow LEMON's tools",
  exclude: "{file} does not exclude LEMON's rule file",
  unreadable: "{file} cannot be read",
};

export const reasonText = (item: Item): string =>
  (REASONS[item.reason] ?? REASONS.unreadable ?? "").replace("{file}", item.file);

export function statusOf(items: Item[]): ToolStatus {
  if (items.length > 0 && items.every((i) => i.state === "ok")) return { state: "connected" };
  if (items.every((i) => i.state === "absent")) return { state: "not-connected" };
  const bad = items.find((i) => i.state === "differs") ?? items.find((i) => i.state === "absent");
  const item = bad as Item;
  return {
    state: "needs-attention",
    reason: reasonText(item),
    reasonKey: item.reason,
    file: item.file,
    items,
  };
}

export async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** What one file of a tool holds. */
async function itemsOf(spec: FileSpec): Promise<Item[]> {
  try {
    return spec.inspect(await readText(spec.path));
  } catch {
    return [{ reason: "unreadable", file: spec.name, state: "differs" }];
  }
}

/**
 * The hooks of an agent that reads several files with them (section 4.2): they stand when one of
 * the files has them, and need attention when one that LEMON writes has old ones. A file LEMON never
 * writes counts only when it has them all.
 */
export async function hookItems(written: FileSpec[], shared: FileSpec[]): Promise<Item[]> {
  const found = await Promise.all(written.map(itemsOf));
  const bad = found.find((items) => items.some((i) => i.state === "differs"));
  if (bad) return bad;
  const all = (items: Item[]) => items.length > 0 && items.every((i) => i.state === "ok");
  const others = await Promise.all(shared.map(itemsOf));
  return [...found, ...others].find(all) ?? found.find((i) => i.some(isThere)) ?? found[0] ?? [];
}
const isThere = (item: Item) => item.state !== "absent";

/** The status of a tool from its files on disk; `hooks` stands for the files with its hooks. */
export async function toolStatus(specs: FileSpec[], hooks: Item[] = []): Promise<ToolStatus> {
  const items = await Promise.all(specs.map(itemsOf));
  return statusOf([...hooks, ...items.flat()]);
}

/** "Connected", "Not connected" or "Needs attention: <reason>". */
export function statusLabel(status: ToolStatus): string {
  if (status.state === "connected") return "Connected";
  if (status.state === "not-connected") return "Not connected";
  return `Needs attention: ${status.reason}`;
}
