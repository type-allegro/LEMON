// The shapes the Electron main process shares with the renderer.
// Decision 3 of docs/remote.md section 10: the desktop programs never import from ui/. These
// declarations repeat ui/remote.ts and ui/contract.ts. desktop/shapes.test.ts proves that both
// sides accept the same values, so a change on one side that is not made on the other fails a test.

/** "local" is this computer's own host. A paired host is "h-" plus 16 lowercase hex of SHA-256(public key). */
export type HostRef = "local" | `h-${string}`;
/** Upper-case hex groups of SHA-256(public key): "3F2A-9C11-77D0-1B4E". */
export type Fingerprint = string;

export type ErrorKind =
  "invalid" | "not_found" | "stale" | "conflict" | "unsupported" | "damaged" | "internal";
export const ERROR_KINDS: readonly ErrorKind[] = [
  "invalid",
  "not_found",
  "stale",
  "conflict",
  "unsupported",
  "damaged",
  "internal",
];

export type ConnectionState =
  "idle" | "connecting" | "connected" | "lost" | "refused" | "incompatible";
export const CONNECTION_STATES: readonly ConnectionState[] = [
  "idle",
  "connecting",
  "connected",
  "lost",
  "refused",
  "incompatible",
];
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
export const CONNECTION_REASONS: readonly ConnectionReason[] = [
  "waiting",
  "address",
  "starting",
  "dropped",
  "timeout",
  "key",
  "setup",
  "protocol",
  "identity",
];

/** Exit codes of `lemon-host client`: 0 stdin closed, 1 setup, 2 waiting, 3 key, 4 address, 5 starting, 6 dropped. */
export type ClientExit = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Additive fields of the `hello` result. */
export interface HelloExtras {
  time: number;
  started: number;
  methods: string[];
}

export interface Destination {
  host: Fingerprint;
  targets: string[];
}

export interface UncertainWrite {
  id: string;
  method: string;
  params: Record<string, unknown>;
  key: string;
  sentAt: number;
}
export interface Reconciled {
  method: string;
  key: string;
  outcome: "applied" | "refused" | "unknown";
  kind: ErrorKind | null;
  message: string;
  at: number;
}

export interface HostView {
  ref: HostRef;
  label: string;
  local: boolean;
  fingerprint: Fingerprint;
  state: ConnectionState;
  reason: ConnectionReason | null;
  detail: string;
  since: number;
  lastConnected: number | null;
  os: string | null;
  version: string | null;
  protocol: number | null;
  clockOffsetMs: number | null;
  methods: string[];
  autoConnect: boolean;
  uncertain: Pick<UncertainWrite, "method" | "key" | "sentAt"> | null;
  reconciled: Reconciled | null;
  port: number | null;
}

export type ClientErrorKind = ErrorKind | "away" | "refused" | "incompatible" | "unconfirmed";
export const CLIENT_ERROR_KINDS: readonly ClientErrorKind[] = [
  ...ERROR_KINDS,
  "away",
  "refused",
  "incompatible",
  "unconfirmed",
];
export interface ClientErrorData {
  host?: HostRef;
  state?: ConnectionState;
  uncertain?: { method: string; key: string };
  destination?: Destination;
  previous?: Destination | null;
}

export interface CallOptions {
  host?: HostRef;
  confirm?: Destination;
}
export type BridgeReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { message: string; kind: ClientErrorKind; data?: ClientErrorData } };

export type DispatchMethod = "run.start" | "run.assign";

export interface PairingCode {
  code: string;
  fingerprint: Fingerprint;
  address: string;
  port: number;
}

export interface ClientMethods {
  "hosts.list": [Record<string, never>, { hosts: HostView[]; current: HostRef }];
  "hosts.select": [{ host: HostRef }, { current: HostRef }];
  "hosts.connect": [{ host: HostRef }, HostView];
  "hosts.disconnect": [{ host: HostRef }, HostView];
  "hosts.addresses": [Record<string, never>, { addresses: string[] }];
  "hosts.pairBegin": [{ name: string; address: string; port?: number }, PairingCode];
  "hosts.pairFinish": [{ name: string; code: string; replace?: boolean }, HostView];
  "hosts.unpair": [{ host: HostRef }, { removed: HostRef }];
  "hosts.seen": [
    { host: HostRef; run: string; seq?: number },
    { seq: number; previous: number | null },
  ];
  "hosts.destination": [{ project: string }, { confirmed: Destination | null }];
}
export type ClientMethod = keyof ClientMethods;
export const CLIENT_METHODS: readonly ClientMethod[] = [
  "hosts.list",
  "hosts.select",
  "hosts.connect",
  "hosts.disconnect",
  "hosts.addresses",
  "hosts.pairBegin",
  "hosts.pairFinish",
  "hosts.unpair",
  "hosts.seen",
  "hosts.destination",
];

export interface ClientState {
  version: 1;
  current: HostRef;
  hosts: Record<string, { autoConnect: boolean }>;
  seen: Record<string, number>;
  confirmed: Record<string, Destination>;
  uncertain: Record<string, UncertainWrite>;
}
