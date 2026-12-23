/** Test support for the hosts area. Not imported by product code. */
import { act, render } from "@testing-library/react";
import { vi } from "vitest";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureInfo, fixtureStates, hostError, type FakeHost } from "../testing";
import type { HostRef, HostView } from "../../remote";
import { HostsBanners } from "./Banners";
import { hostsCommands } from "./commands";
import { controllerFor } from "./controller";
import { HostsOverlay } from "./Overlay";
import { HostsStatus } from "./Status";

export const projectId = fixtureStates["frame-lab"].blueprint.id;

export function view(over: Partial<HostView> = {}): HostView {
  return {
    ref: "local",
    label: "Local",
    local: true,
    fingerprint: "3F2A-9C11-77D0-1B4E",
    state: "connected",
    reason: null,
    detail: "",
    since: Date.now(),
    lastConnected: Date.now(),
    os: "TestOS",
    version: "9.8.7",
    protocol: 1,
    clockOffsetMs: 0,
    methods: [],
    autoConnect: true,
    uncertain: null,
    reconciled: null,
    port: null,
    ...over,
  };
}

export const remote = (over: Partial<HostView> = {}) =>
  view({
    ref: "h-0123456789abcdef",
    label: "Laptop",
    local: false,
    fingerprint: "1A2B-3C4D-5E6F-7A8B",
    ...over,
  });

/** What the scripted `hosts.*` methods answer. Tests change it between polls. */
export interface World {
  hosts: HostView[];
  current: HostRef;
  started: number;
  addresses: string[];
}

export function script(host: FakeHost, world: World) {
  host.on("hosts.list", () => ({ hosts: structuredClone(world.hosts), current: world.current }));
  host.on("hosts.addresses", () => ({ addresses: world.addresses }));
  host.on("hosts.select", ({ host: ref }) => {
    world.current = ref;
    return { current: ref };
  });
  const find = (ref: HostRef) => {
    const found = world.hosts.find((h) => h.ref === ref);
    if (!found) throw hostError("not_found", "Unknown host.");
    return found;
  };
  host.on("hosts.connect", ({ host: ref }) => structuredClone(find(ref)));
  host.on("hosts.disconnect", ({ host: ref }) => structuredClone(find(ref)));
  host.on("hosts.unpair", ({ host: ref }) => {
    world.hosts = world.hosts.filter((h) => h.ref !== ref);
    return { removed: ref };
  });
  host.on("hello", () => ({ ...fixtureInfo, started: world.started }));
}

export function stubBrowser() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
}

export function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

export function mount(
  world: World,
  options: { open?: boolean; unsupported?: boolean; connecting?: boolean } = {},
) {
  const host = createFakeHost();
  script(host, world);
  if (options.unsupported)
    host.on("hosts.list", () => {
      throw hostError("unsupported", "Unknown method.");
    });
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  // The window has said hello, as the app does at its start. `connecting: true` leaves that open.
  if (!options.connecting) store.setState({ connection: { status: "ready", info: fixtureInfo } });
  const commands = [...createCommands(store), ...hostsCommands(store)];
  const rendered = render(
    <AppProvider store={store} commands={commands}>
      <HostsBanners />
      <HostsStatus />
      <HostsOverlay />
    </AppProvider>,
  );
  const command = (id: string) => {
    const found = commands.find((c) => c.id === id);
    if (!found) throw new Error("No command " + id);
    return found;
  };
  return { host, env, store, commands, command, rendered, controller: controllerFor(store) };
}

/** Lets pending promises and zero-delay work finish. */
export async function settle(ms = 0) {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
    else await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

export const hostsOf = (...list: HostView[]): World => ({
  hosts: list,
  current: list[0]?.ref ?? "local",
  started: 1,
  addresses: ["100.64.0.7", "192.168.1.5"],
});
