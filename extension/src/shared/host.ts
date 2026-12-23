// Wire types of the host methods every connection has (docs/protocol.md and docs/remote.md), and
// the map of every method the extension, the SDK and the CLI may call (docs/extension.md
// section 22.1). Coordinator-owned: change only together with the contract.
import type { ChangesMethods } from "./changes";
import type { CodeRunMethods } from "./coderun";
import type { FlowMethods } from "./flow";
import type { JournalMethods } from "./journal";
import type { SessionMethods } from "./session";

/** A paired client of this host (`docs/remote.md` section 3; `LinkStatus` of `ui/remote.ts`). */
export interface LinkStatus {
  peer: string;
  label: string;
  fingerprint: string;
  state: "connected" | "away" | "refused";
  /** Host clock, Unix milliseconds. */
  since: number;
  lastConnected: number | null;
}

export interface HostMethods {
  hello: {
    params: Record<string, never>;
    result: {
      protocol: number;
      host: string;
      remote: boolean;
      os: string;
      version: string;
      time: number;
      started: number;
      methods: string[];
    };
  };
  "host.status": {
    params: Record<string, never>;
    result: { activeRuns: number; links: LinkStatus[] };
  };
  shutdown: { params: Record<string, never>; result: { stopping: true } };
}

/** Every method of contract 2 by name, with its params and result. */
export type LemonMethods = HostMethods &
  JournalMethods &
  SessionMethods &
  FlowMethods &
  ChangesMethods &
  CodeRunMethods;

export type LemonMethod = keyof LemonMethods;
export type Params<M extends LemonMethod> = LemonMethods[M]["params"];
export type Result<M extends LemonMethod> = LemonMethods[M]["result"];

/** Methods a remote connection may call (R in section 22.1), besides `hello` and `host.status`. */
export const REMOTE_METHODS: readonly LemonMethod[] = [
  "journal.status",
  "journal.workspaces",
  "journal.since",
  "journal.wait",
  "journal.sessions",
  "journal.session",
  "journal.episodes",
  "journal.episode",
  "journal.blame",
  "journal.version",
  "journal.file",
  "journal.decisions",
  "journal.decide",
  "session.start",
  "session.send",
  "session.pause",
  "session.interrupt",
  "session.stop",
  "session.resume",
  "session.continue",
  "session.list",
  "session.show",
  "session.tools",
  "approval.decide",
  "approval.list",
  "approval.rules",
  "approval.saveRule",
  "approval.removeRule",
  "question.answer",
  "question.list",
  "transcript.status",
  "transcript.list",
  "transcript.import",
  "flow.graph",
  "flow.node",
  "flow.find",
  "flow.refresh",
  "flow.status",
  "flow.impact",
  "changes.list",
  "changes.file",
  "revert.preview",
  "revert.apply",
  "usage.show",
  "coderun.start",
  "coderun.ready",
  "coderun.list",
  "coderun.show",
  "coderun.events",
  "coderun.preview",
  "coderun.pause",
  "coderun.resume",
  "coderun.cancel",
  "coderun.retry",
  "coderun.assign",
  "coderun.markDone",
  "coderun.resolve",
  "coderun.setVerify",
  "coderun.approve",
  "coderun.reject",
  "coderun.recheck",
];
