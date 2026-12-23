// Decision 3 of docs/remote.md section 10: desktop/shapes.cts repeats what ui/remote.ts and
// ui/contract.ts declare. This test proves that both declarations agree. At the type level (npx tsc
// --noEmit checks this file) every shared type is assignable in both directions. At run time the
// same sample values, typed by the ui declaration, are accepted by the desktop code, and the
// lists of names in shapes.cts equal the unions in ui/.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type * as C from "../ui/contract.ts";
import type * as U from "../ui/remote.ts";
import type * as LS from "./link-state.cts";
import type * as S from "./shapes.cts";
import { loadCts, unloadCts } from "./testing/load.ts";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Holds<T extends true> = T;

/** Every line is a compile-time check: it fails to type-check when the two declarations differ. */
export type Agreement = [
  Holds<Same<S.HostRef, U.HostRef>>,
  Holds<Same<S.Fingerprint, U.Fingerprint>>,
  Holds<Same<S.ErrorKind, C.ErrorKind>>,
  Holds<Same<S.ConnectionState, U.ConnectionState>>,
  Holds<Same<S.ConnectionReason, U.ConnectionReason>>,
  Holds<Same<S.ClientExit, U.ClientExit>>,
  Holds<Same<S.HelloExtras, U.HelloExtras>>,
  Holds<Same<S.Destination, U.Destination>>,
  Holds<Same<S.UncertainWrite, U.UncertainWrite>>,
  Holds<Same<S.Reconciled, U.Reconciled>>,
  Holds<Same<S.HostView, U.HostView>>,
  Holds<Same<S.ClientErrorKind, U.ClientErrorKind>>,
  Holds<Same<S.ClientErrorData, U.ClientErrorData>>,
  Holds<Same<S.CallOptions, U.CallOptions>>,
  Holds<Same<S.BridgeReply, U.BridgeReply>>,
  Holds<Same<S.DispatchMethod, U.DispatchMethod>>,
  Holds<Same<S.PairingCode, U.PairingCode>>,
  Holds<Same<S.ClientMethods, U.ClientMethods>>,
  Holds<Same<S.ClientMethod, U.ClientMethod>>,
  Holds<Same<S.ClientState, U.ClientState>>,
];

let shapes: typeof S;
let L: typeof LS;
beforeAll(async () => {
  shapes = await loadCts<typeof S>("shapes");
  L = await loadCts<typeof LS>("link-state");
});
afterAll(unloadCts);

const FP = "3F2A-9C11-77D0-1B4E";
const destination: U.Destination = { host: FP, targets: ["claude/opus-4", "codex"] };
const uncertain: U.UncertainWrite = {
  id: "t-7",
  method: "project.edit",
  params: { project: "p-1", base: 3, change: "c-1" },
  key: "c-1",
  sentAt: 1_700_000_000_000,
};
const reconciled: U.Reconciled = {
  method: "project.edit",
  key: "c-1",
  outcome: "refused",
  kind: "stale",
  message: "The project changed.",
  at: 1_700_000_001_000,
};
const hostView: U.HostView = {
  ref: "h-3f2a9c1177d01b4e",
  label: "Desk",
  local: false,
  fingerprint: FP,
  state: "lost",
  reason: "dropped",
  detail: "The connection dropped. Trying again.",
  since: 1,
  lastConnected: 2,
  os: "linux",
  version: "0.1.0",
  protocol: 1,
  clockOffsetMs: -40,
  methods: ["hello"],
  autoConnect: true,
  uncertain: { method: uncertain.method, key: uncertain.key, sentAt: uncertain.sentAt },
  reconciled,
  port: 47100,
};
const clientState: U.ClientState = {
  version: 1,
  current: "h-3f2a9c1177d01b4e",
  hosts: { local: { autoConnect: true }, "h-3f2a9c1177d01b4e": { autoConnect: false } },
  seen: { "local/r-1": 4 },
  confirmed: { "p-1": destination },
  uncertain: { "h-3f2a9c1177d01b4e": uncertain },
};

/** Names of a union, taken from a record that the compiler forces to be complete. */
const names = (record: Record<string, true>) => Object.keys(record).sort();
const sorted = (list: readonly string[]) => [...list].sort();

describe("desktop/shapes.cts agrees with ui/", () => {
  it("every shared type is assignable in both directions", () => {
    // The checks are in the type Agreement above. These assignments repeat them with values.
    const fromUi: S.HostView = hostView;
    const toUi: U.HostView = fromUi;
    const state: S.ClientState = clientState;
    const back: U.ClientState = state;
    const reply: S.BridgeReply = {
      ok: false,
      error: { message: "No.", kind: "unconfirmed", data: { destination, previous: null } },
    };
    const uiReply: U.BridgeReply = reply;
    const options: S.CallOptions = { host: "local", confirm: destination };
    const uiOptions: U.CallOptions = options;
    expect(toUi).toEqual(hostView);
    expect(back).toEqual(clientState);
    expect(uiReply).toEqual(reply);
    expect(uiOptions).toEqual(options);
  });

  it("the unions list the same names", () => {
    const states: Record<U.ConnectionState, true> = {
      idle: true,
      connecting: true,
      connected: true,
      lost: true,
      refused: true,
      incompatible: true,
    };
    const reasons: Record<U.ConnectionReason, true> = {
      waiting: true,
      address: true,
      starting: true,
      dropped: true,
      timeout: true,
      key: true,
      setup: true,
      protocol: true,
      identity: true,
    };
    const kinds: Record<C.ErrorKind, true> = {
      invalid: true,
      not_found: true,
      stale: true,
      conflict: true,
      unsupported: true,
      damaged: true,
      internal: true,
    };
    const clientKinds: Record<U.ClientErrorKind, true> = {
      ...kinds,
      away: true,
      refused: true,
      incompatible: true,
      unconfirmed: true,
    };
    const methods: Record<U.ClientMethod, true> = {
      "hosts.list": true,
      "hosts.select": true,
      "hosts.connect": true,
      "hosts.disconnect": true,
      "hosts.addresses": true,
      "hosts.pairBegin": true,
      "hosts.pairFinish": true,
      "hosts.unpair": true,
      "hosts.seen": true,
      "hosts.destination": true,
    };
    expect(sorted(shapes.CONNECTION_STATES)).toEqual(names(states));
    expect(sorted(shapes.CONNECTION_REASONS)).toEqual(names(reasons));
    expect(sorted(shapes.ERROR_KINDS)).toEqual(names(kinds));
    expect(sorted(shapes.CLIENT_ERROR_KINDS)).toEqual(names(clientKinds));
    expect(sorted(shapes.CLIENT_METHODS)).toEqual(names(methods));
  });

  it("values typed by ui/ are accepted by the desktop code, and what it makes has ui/'s fields", () => {
    // remote.json as ui/ types it is read back unchanged.
    expect(L.parseClientState(JSON.stringify(clientState))).toEqual(clientState);
    // A destination of ui/ is a destination to the desktop rules.
    expect(L.sameDestination(destination, { host: FP, targets: [...destination.targets] })).toBe(
      true,
    );
    const dispatch = {
      project: "p-1",
      command: "c",
      base: 1,
      implementation: { provider: "claude", model: "opus-4" },
      regression: { provider: "codex", model: null },
    };
    expect(L.destinationOf("run.start", dispatch, FP)).toEqual(destination);
    // A host view made by the desktop has exactly the fields of ui/'s HostView.
    const state = L.initial({
      ref: "h-3f2a9c1177d01b4e",
      label: "Desk",
      fingerprint: FP,
      pinned: null,
      session: "t",
      autoConnect: true,
      uncertain,
      now: 1,
    });
    const view: S.HostView = L.view(state);
    const asUi: U.HostView = view;
    expect(Object.keys(asUi).sort()).toEqual(Object.keys(hostView).sort());
    expect(Object.keys(asUi.uncertain ?? {}).sort()).toEqual(
      Object.keys(hostView.uncertain ?? {}).sort(),
    );
    // Refusals made by the desktop have the shape of ui/'s BridgeReply.
    const refusal: U.BridgeReply = L.refuse("away", "The host is not connected.", {
      host: "local",
      state: "lost",
      uncertain: { method: "project.edit", key: "c-1" },
    });
    expect(refusal).toEqual({
      ok: false,
      error: {
        message: "The host is not connected.",
        kind: "away",
        data: { host: "local", state: "lost", uncertain: { method: "project.edit", key: "c-1" } },
      },
    });
    // Reconciled and the exit codes round-trip through JSON unchanged.
    expect(JSON.parse(JSON.stringify(reconciled))).toEqual(reconciled);
    const exits: Record<U.ClientExit, true> = {
      0: true,
      1: true,
      2: true,
      3: true,
      4: true,
      5: true,
      6: true,
    };
    const own: Record<S.ClientExit, true> = exits;
    expect(Object.keys(own).sort()).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
  });
});
