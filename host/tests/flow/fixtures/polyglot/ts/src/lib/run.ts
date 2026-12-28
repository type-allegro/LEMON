import { format } from "../util/fmt.js";
export type { Opts } from "../types.js";

export function run(read: unknown, opts: { verbose: boolean }): string {
  return format(String(opts.verbose) + typeof read);
}
