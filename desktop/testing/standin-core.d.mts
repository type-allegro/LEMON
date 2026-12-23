import type { Readable } from "node:stream";

export interface StandInIo {
  argv: string[];
  plan: Record<string, unknown>;
  input: Readable;
  out(text: string, done?: () => void): unknown;
  err(text: string, done?: () => void): unknown;
  exit(code: number): void;
  setTimeout(run: () => void, ms: number): unknown;
  setInterval(run: () => void, ms: number): unknown;
}
export function run(io: StandInIo): void;
