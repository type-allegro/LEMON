// Small text helpers of Connect (docs/extension.md section 4.14): newline style, indentation,
// hashes and deep equality.
import { createHash } from "node:crypto";

export const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/** The newline style of a file: that of its first line break, `\n` when it has none. */
export function newlineOf(text: string): "\n" | "\r\n" {
  const at = text.indexOf("\n");
  return at > 0 && text[at - 1] === "\r" ? "\r\n" : "\n";
}

/** The line in which the offset `at` is, counted from 1. */
export const lineAt = (text: string, at: number): number =>
  (text.slice(0, at).match(/\r\n?|\n/g)?.length ?? 0) + 1;

/** One level of indentation: that of the first indented line, else two spaces. */
export function indentOf(text: string): string {
  const found = /^([ \t]+)\S/m.exec(text);
  return found?.[1] ?? "  ";
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return (
    keys.length === Object.keys(y).length && keys.every((k) => k in y && deepEqual(x[k], y[k]))
  );
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The text without its leading byte order mark. */
export const withoutBom = (text: string): string => text.replace(/^﻿/, "");
