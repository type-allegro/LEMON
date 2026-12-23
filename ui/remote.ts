/**
 * Remote hosts: types shared by the Electron main process (connection manager) and the renderer.
 * Types only. The contract is docs/remote.md. Host protocol types stay in ./contract.ts.
 */
import type { ErrorKind } from "./contract";

/** "local" is this computer's own host. A paired host is "h-" plus 16 lowercase hex of SHA-256(public key). */
export type HostRef = "local" | `h-${string}`;
/** Upper-case hex groups of SHA-256(public key): "3F2A-9C11-77D0-1B4E". Shown next to every host label. */
export type Fingerprint = string;

export type ConnectionState =
  "idle" | "connecting" | "connected" | "lost" | "refused" | "incompatible";
/** Why a host is in its state. null while connected or idle. */
export type ConnectionReason =
  | "waiting"
  | "address"
  | "starting"
  | "dropped"
  | "timeout"
  | "key"
  | "setup"
  | "protocol"
  | "identity";

/**
 * Exit codes of `lemon-host client`: 0 stdin closed, 1 setup, 2 waiting, 3 key, 4 address,
 * 5 starting (no local host), 6 dropped. The manager branches on these, never on stderr text.
 */
export type ClientExit = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Additive fields of the `hello` result (protocol stays 1). */
export interface HelloExtras {
  /** Host clock, Unix milliseconds, when the reply was made. Display only. */
  time: number;
  /** Unix milliseconds when this host process started. A new value means the host restarted. */
  started: number;
  /** Sorted method names this connection may call. A remote connection never lists shutdown. */
  methods: string[];
}

/** One paired client as the host sees it. In `host.status` only on a local connection. */
export interface LinkStatus {
  peer: `c-${string}`;
  label: string;
  fingerprint: Fingerprint;
  state: "connected" | "away" | "refused";
  /** Host clock, Unix milliseconds. */
  since: number;
  lastConnected: number | null;
}
export interface HostStatusExtras {
  /** Empty on a remote connection. */
  links: LinkStatus[];
}

/**
 * Where a dispatch goes. `targets` are the sorted, distinct assignees named by the call's params,
 * each written as `provider` or `provider/model`. Compared with the last confirmed one for the project.
 */
export interface Destination {
  host: Fingerprint;
  targets: string[];
}

/** A write sent to a host whose reply never arrived. Repeated verbatim after reconnecting. */
export interface UncertainWrite {
  id: string;
  method: string;
  params: Record<string, unknown>;
  /** The change or command ID that makes the repeat idempotent. */
  key: string;
  /** Client clock, Unix milliseconds. */
  sentAt: number;
}
export interface Reconciled {
  method: string;
  key: string;
  outcome: "applied" | "refused" | "unknown";
  kind: ErrorKind | null;
  message: string;
  /** Client clock, Unix milliseconds. */
  at: number;
}

/** What `hosts.list` returns for each host. Times are client clock, Unix milliseconds. */
export interface HostView {
  ref: HostRef;
  /** Chosen by the user while pairing. Product code never compares labels. */
  label: string;
  local: boolean;
  fingerprint: Fingerprint;
  state: ConnectionState;
  reason: ConnectionReason | null;
  /** English sentence for the status bar and the host menu. Never contains a key, address or path. */
  detail: string;
  since: number;
  lastConnected: number | null;
  os: string | null;
  version: string | null;
  protocol: number | null;
  /** Estimated host clock minus client clock. Display only. */
  clockOffsetMs: number | null;
  /** From hello. Empty until the first connection in this app session. */
  methods: string[];
  autoConnect: boolean;
  uncertain: Pick<UncertainWrite, "method" | "key" | "sentAt"> | null;
  /** The TCP port this computer listens on for that host while it connects. Null for the local host. */
  port: number | null;
  reconciled: Reconciled | null;
}

/** Errors the bridge adds to the host's kinds. */
export type ClientErrorKind = ErrorKind | "away" | "refused" | "incompatible" | "unconfirmed";
export interface ClientErrorData {
  host?: HostRef;
  state?: ConnectionState;
  /** Set when a write was sent and its reply was lost. */
  uncertain?: { method: string; key: string };
  /** Set with kind "unconfirmed". */
  destination?: Destination;
  previous?: Destination | null;
}
export type ClientError = Error & { kind: ClientErrorKind; data?: ClientErrorData };

/** Third argument of window.lemon.call. An omitted host means the current host (see hosts.select). */
export interface CallOptions {
  host?: HostRef;
  /** Required on a dispatching method when its destination differs from the last confirmed one. */
  confirm?: Destination;
}
/**
 * What window.lemon.call resolves with. It never rejects for a refused request, because an Error
 * that crosses Electron's context bridge keeps only its message.
 */
export type BridgeReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { message: string; kind: ClientErrorKind; data?: ClientErrorData } };
export type BridgeCall = (
  method: string,
  params: Record<string, unknown>,
  options?: CallOptions,
) => Promise<BridgeReply>;

/** Dispatching methods, from docs/runtime.md. Their params carry one or two assignments. */
export type DispatchMethod = "run.start" | "run.assign";

export interface PairingCode {
  /** One line to paste on the host: "lemonc1" and 84 hex digits. */
  code: string;
  fingerprint: Fingerprint;
  address: string;
  port: number;
}

/** Methods the main process answers itself through window.lemon.call. Never forwarded to a host. */
export interface ClientMethods {
  "hosts.list": [Record<string, never>, { hosts: HostView[]; current: HostRef }];
  "hosts.select": [{ host: HostRef }, { current: HostRef }];
  "hosts.connect": [{ host: HostRef }, HostView];
  "hosts.disconnect": [{ host: HostRef }, HostView];
  "hosts.addresses": [Record<string, never>, { addresses: string[] }];
  "hosts.pairBegin": [{ name: string; address: string; port?: number }, PairingCode];
  "hosts.pairFinish": [{ name: string; code: string; replace?: boolean }, HostView];
  "hosts.unpair": [{ host: HostRef }, { removed: HostRef }];
  /** Without seq it only reads. With seq it stores the maximum of the old and new value. */
  "hosts.seen": [
    { host: HostRef; run: string; seq?: number },
    { seq: number; previous: number | null },
  ];
  "hosts.destination": [{ project: string }, { confirmed: Destination | null }];
}
export type ClientMethod = keyof ClientMethods;

/**
 * `<userData>/remote.json`, mode 0600, written by the main process only. Never keys. Write params
 * appear only in `uncertain`, until the host answers.
 */
export interface ClientState {
  version: 1;
  current: HostRef;
  hosts: Record<string, { autoConnect: boolean }>;
  /** `${HostRef}/${runId}` to the highest event sequence the user has seen. */
  seen: Record<string, number>;
  /** Project ID to the destination the user last confirmed for it. */
  confirmed: Record<string, Destination>;
  /** At most one per host. */
  uncertain: Record<string, UncertainWrite>;
}
