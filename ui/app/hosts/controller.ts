/**
 * The hosts area's state, one per AppStore. It polls `hosts.list`, keeps the store's `away` field in
 * step with the current host and recovers after a host restart. The only way to the host is
 * `store.getState().env.host`.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClientMethod, ClientMethods, HostRef, HostView, PairingCode } from "../../remote";
import { asHostError } from "../host";
import type { AppStore } from "../store";
import { awaySentence, codeName, connectBlock, labelOf, pairedNotConnected } from "./model";

export const pollMs = 1000;
/** While the window is hidden the poll is this many times slower. */
export const hiddenFactor = 5;

export type Adding = { mode: "add" } | { mode: "again"; ref: HostRef };

export interface HostsState {
  /** `unknown` until `hosts.list` answered. `no` when this build has no connection manager. */
  support: "unknown" | "yes" | "no";
  hosts: HostView[];
  current: HostRef | null;
  /** Client clock at the last answer, for "waiting longer than 60 s". */
  now: number;
  menuOpen: boolean;
  adding: Adding | null;
  removing: HostRef | null;
  /** `${ref}:${reconciled.at}` of notes the user dismissed. */
  dismissed: string[];
  /** Ports that `hosts.pairBegin` returned in this session. Stand-in until HostView carries one. */
  ports: Record<string, number>;
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; message: string };

export interface Paired {
  host: HostView;
  /** The host after `hosts.connect`, or null when that was refused. */
  connection: HostView | null;
  refusal: string | null;
}

export interface Controller {
  state: StoreApi<HostsState>;
  /** Starts polling while at least one component holds it. Returns the release function. */
  retain(): () => void;
  refresh(): Promise<void>;
  current(): HostView | undefined;
  setMenu(open: boolean): void;
  openAdd(): void;
  openAgain(ref: HostRef): void;
  closeAdd(): void;
  askRemove(ref: HostRef): void;
  cancelRemove(): void;
  dismiss(key: string): void;
  select(ref: HostRef): Promise<string | null>;
  connect(ref: HostRef): Promise<string | null>;
  disconnect(ref: HostRef): Promise<string | null>;
  unpair(ref: HostRef): Promise<string | null>;
  addresses(): Promise<Attempt<string[]>>;
  /**
   * Makes the code for this computer. `again` is the host that is paired again: its label is in
   * use, so the code is asked for under another name (see `codeName`) and the label is kept by
   * `pairFinish`.
   */
  pairBegin(input: {
    name: string;
    address: string;
    port?: number;
    again?: HostRef;
  }): Promise<Attempt<PairingCode>>;
  pairFinish(input: {
    name: string;
    code: string;
    replace: boolean;
    port: number | null;
  }): Promise<Attempt<Paired>>;
}

const controllers = new WeakMap<AppStore, Controller>();

export function controllerFor(store: AppStore): Controller {
  let made = controllers.get(store);
  if (!made) {
    made = createController(store);
    controllers.set(store, made);
  }
  return made;
}

async function attempt<T>(job: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await job() };
  } catch (reason) {
    return { ok: false, message: asHostError(reason).message };
  }
}

function createController(store: AppStore): Controller {
  const state = createStore<HostsState>()(() => ({
    support: "unknown",
    hosts: [],
    current: null,
    now: Date.now(),
    menuOpen: false,
    adding: null,
    removing: null,
    dismissed: [],
    ports: {},
  }));
  const ask = <M extends ClientMethod>(method: M, params: ClientMethods[M][0]) =>
    store.getState().env.host.call(method, params) as Promise<ClientMethods[M][1]>;

  let holders = 0;
  let alive = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inflight: Promise<void> | null = null;
  let again = false;
  let lastCurrent: HostRef | null = null;
  let loadedAt = Date.now();
  // `started` of the last hello, per host. A different value means the host process restarted.
  const started = new Map<HostRef, number>();
  let checked: string | null = null;
  let checking = false;

  // How many hellos of the app were answered. A list that was asked for before the last of them
  // may still say that the current host is connecting.
  let answered = 0;

  // `${ref}:${at}` of the last outcome of an uncertain write that was passed on to the store.
  let reconciled: string | null = null;

  store.subscribe((app, before) => {
    // A call was answered `away`: the link is not what the last list said. Read it now, so that
    // the status bar and the banners never say Connected for a call that says it is not.
    if (app.awayAnswers !== before.awayAnswers && alive) void refresh();
    // "What was loaded at T" is the last time the open project was replaced.
    if (app.project !== before.project) loadedAt = Date.now();
    // An answered hello proves that the current host is connected. Changes are on from that moment
    // and the list is read again now, not at the next poll: the window never says Connected while
    // its changes are disabled.
    if (app.connection.status === "ready" && before.connection.status !== "ready") {
      answered += 1;
      if (app.away) app.setAway(null);
      if (alive) void refresh();
    }
  });

  const currentView = () => {
    const { hosts, current } = state.getState();
    return hosts.find((h) => h.ref === current);
  };

  /** After the current host is connected again: learn whether it restarted or the app never said hello. */
  async function recover(view: HostView) {
    const key = `${view.ref}:${view.since}:${view.lastConnected ?? ""}`;
    if (key === checked || checking) return;
    if (store.getState().connection.status === "connecting") return;
    checking = true;
    checked = key;
    try {
      const info = await store.getState().env.host.call("hello", {});
      const before = started.get(view.ref);
      started.set(view.ref, info.started);
      const restarted = before !== undefined && before !== info.started;
      if (restarted || store.getState().connection.status !== "ready") {
        await store.getState().connect();
        // A hello that failed is said again at the next poll: the window is not left without one.
        if (store.getState().connection.status !== "ready") checked = null;
      }
      if (restarted) await store.getState().reload();
    } catch {
      // The host went away again. The next poll sees it and the key is tried again.
      checked = null;
    } finally {
      checking = false;
    }
  }

  function apply(hosts: HostView[], current: HostRef, fresh: boolean) {
    const first = state.getState().support !== "yes";
    state.setState({ support: "yes", hosts, current, now: Date.now() });
    if (first) store.getState().setHostShown(true);
    if (lastCurrent !== null && lastCurrent !== current) {
      // The manager changed the current host (for example the old one was removed).
      store.getState().closeProject();
      void store.getState().connect();
    }
    lastCurrent = current;
    // "Paired but not connected" is no longer true once the host is connected, or gone.
    for (const notice of store.getState().notices)
      if (
        hosts.some((h) => h.state === "connected" && notice.text === pairedNotConnected(labelOf(h)))
      )
        store.getState().dismissNotice(notice.id);
    const view = hosts.find((h) => h.ref === current);
    if (!view) return;
    // The host answered the write that was sent before the link dropped: controls that waited for
    // it show what is stored.
    if (view.reconciled) {
      const key = `${view.ref}:${view.reconciled.at}`;
      if (key !== reconciled) {
        reconciled = key;
        void store.getState().settleUncertain(view.reconciled.outcome);
      }
    }
    const app = store.getState();
    const away =
      view.state === "connected" ? null : awaySentence(view, app.project ? loadedAt : null);
    // A list that is older than the app's last hello cannot take the connection away. The list
    // that was asked for after that hello decides.
    if ((fresh || away === null) && app.away !== away) app.setAway(away);
    if (view.state === "connected") void recover(view);
  }

  async function once() {
    const asked = answered;
    let reply: ClientMethods["hosts.list"][1];
    try {
      reply = await ask("hosts.list", {});
    } catch (reason) {
      // Only "unsupported" is an answer. Any other failure is tried again on the next poll.
      if (asHostError(reason).kind === "unsupported" && state.getState().support !== "yes") {
        state.setState({ support: "no", hosts: [], current: null });
      }
      return;
    }
    if (alive) apply(reply.hosts, reply.current, asked === answered);
  }

  /** One `hosts.list` at a time. A request made while one is in flight asks for one more after it. */
  function refresh(): Promise<void> {
    if (inflight) {
      again = true;
      return inflight;
    }
    const run = (async () => {
      do {
        again = false;
        await once();
      } while (again && alive);
    })().finally(() => {
      inflight = null;
    });
    inflight = run;
    return run;
  }

  function schedule() {
    clearTimeout(timer);
    if (!alive || state.getState().support === "no") return;
    const slow = typeof document !== "undefined" && document.hidden;
    timer = setTimeout(() => void tick(), slow ? pollMs * hiddenFactor : pollMs);
  }

  async function tick() {
    clearTimeout(timer);
    await refresh();
    schedule();
  }

  const onVisibility = () => {
    // A request in flight schedules the next one itself. Otherwise the delay changes now.
    if (!inflight) schedule();
  };

  function begin() {
    alive = true;
    if (state.getState().support === "yes") store.getState().setHostShown(true);
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
  }

  function end() {
    alive = false;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    if (state.getState().support === "yes") store.getState().setHostShown(false);
  }

  /** Runs a method on one host, then takes its answer into the list at once. */
  async function act(job: () => Promise<unknown>) {
    const done = await attempt(job);
    await refresh();
    return done.ok ? null : done.message;
  }

  return {
    state,
    retain() {
      holders += 1;
      if (holders === 1) begin();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holders -= 1;
        if (holders === 0) end();
      };
    },
    refresh,
    current: currentView,
    setMenu: (menuOpen) => state.setState({ menuOpen }),
    openAdd: () => state.setState({ adding: { mode: "add" }, menuOpen: false }),
    openAgain: (ref) => state.setState({ adding: { mode: "again", ref }, menuOpen: false }),
    closeAdd: () => state.setState({ adding: null }),
    askRemove: (ref) => state.setState({ removing: ref, menuOpen: false }),
    cancelRemove: () => state.setState({ removing: null }),
    dismiss: (key) => state.setState((s) => ({ dismissed: [...s.dismissed, key] })),

    async select(ref) {
      const done = await attempt(() => ask("hosts.select", { host: ref }));
      if (!done.ok) return done.message;
      lastCurrent = done.value.current;
      // The project list is the new host's. Nothing of the old host's project stays open.
      store.getState().closeProject();
      await store.getState().connect();
      await refresh();
      return null;
    },
    async connect(ref) {
      // Connect starts a connection from Disconnected, and Retry one from Refused or Incompatible.
      // For a host that is connecting, connected or lost the manager has nothing to start: it
      // answers the view unchanged, which the user would take for a click that did nothing.
      const view = state.getState().hosts.find((h) => h.ref === ref);
      if (view && view.state !== "refused" && view.state !== "incompatible") {
        const block = connectBlock(view);
        if (block) return block;
      }
      return act(() => ask("hosts.connect", { host: ref }));
    },
    disconnect: (ref) => act(() => ask("hosts.disconnect", { host: ref })),
    unpair: (ref) => act(() => ask("hosts.unpair", { host: ref })),

    addresses: () => attempt(async () => (await ask("hosts.addresses", {})).addresses),
    pairBegin: ({ again, ...input }) =>
      attempt(() =>
        ask("hosts.pairBegin", {
          ...input,
          ...(again === undefined
            ? {}
            : { name: codeName(state.getState().hosts.map((h) => h.label)) }),
        }),
      ),
    async pairFinish({ name, code, replace, port }) {
      const finished = await attempt(() =>
        ask("hosts.pairFinish", { name, code, ...(replace ? { replace: true } : {}) }),
      );
      if (!finished.ok) return finished;
      const host = finished.value;
      if (port !== null) state.setState((s) => ({ ports: { ...s.ports, [host.ref]: port } }));
      // Finishing connects the new host. A refusal is shown, the pairing stays.
      const joined = await attempt(() => ask("hosts.connect", { host: host.ref }));
      await refresh();
      return {
        ok: true,
        value: {
          host,
          connection: joined.ok ? joined.value : null,
          refusal: joined.ok ? null : joined.message,
        },
      };
    },
  };
}
