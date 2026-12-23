// @lemon-dev/sdk, the TypeScript SDK of docs/extension.md section 21.2: a client of the LEMON host
// over `lemon-host client`, typed by the method maps of extension/src/shared (copied at build time
// into ./shared by scripts/package-sdk.mjs).
export { LemonClient } from "./client.js";
export type { LogEvent, WatchOptions, WhyAnswer } from "./client.js";
export { LemonError, defaultRoot } from "./link.js";
export type { ConnectOptions } from "./link.js";
export type { LemonMethod, LemonMethods, Params, Result } from "./shared/host.js";
export type {
  Decision,
  Episode,
  IngestDetails,
  IngestEvent,
  JournalEvent,
  JournalSince,
  Session,
  Workspace,
} from "./shared/journal.js";
export { checkResult } from "./shared/session.js";
export type { CheckResult, Step } from "./shared/session.js";
