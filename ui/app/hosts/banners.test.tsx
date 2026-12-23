// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { fixtureStates, isOff } from "../testing";
import { hostsOf, mount, projectId, remote, settle, stubBrowser, view } from "./support";

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const rows = () =>
  [...document.querySelectorAll("[data-banner]")].map(
    (r) =>
      [r.getAttribute("data-banner"), r.querySelector(".hosts-banner-text")!.textContent] as const,
  );
const banner = (id: string) => rows().find(([key]) => key === id)?.[1];

describe("banners", () => {
  it("shows nothing for a healthy host", async () => {
    mount(hostsOf(view()));
    await settle(0);
    expect(rows()).toEqual([]);
    expect(document.querySelector(".hosts-banners")).toBeNull();
  });

  it("shows the away sentence only while the current host is not connected", async () => {
    const world = hostsOf(view());
    const { store } = mount(world);
    await settle(0);
    expect(store.getState().away).toBeNull();
    world.hosts = [view({ state: "lost" })];
    await settle(1000);
    expect(banner("away")).toBe("This computer is not connected. Changes are disabled.");
    expect(store.getState().away).toBe(banner("away"));
    world.hosts = [view({ state: "connected" })];
    await settle(1000);
    expect(banner("away")).toBeUndefined();
    expect(store.getState().away).toBeNull();
  });

  it("names the label and the time the open project was loaded", async () => {
    const world = hostsOf(remote());
    const { store, host } = mount(world);
    await settle(0);
    await store.getState().openProject(projectId);
    world.hosts = [remote({ state: "connecting" })];
    await settle(1000);
    const sentence = store.getState().away!;
    expect(sentence).toMatch(
      /^Laptop is not connected\. Showing what was loaded at \d{2}:\d{2}:\d{2}\. Changes are disabled\.$/,
    );
    expect(banner("away")).toBe(sentence);
    // The project stays visible and no write is sent.
    expect(store.getState().project).not.toBeNull();
    const node = fixtureStates["frame-lab"].blueprint.nodes[0]!.id;
    expect(await store.getState().edit({ op: "fold", ids: [node], folded: true })).toBe(false);
    expect(host.of("project.edit")).toEqual([]);
  });

  it("follows each state of the current host with setAway", async () => {
    const world = hostsOf(view());
    const { store } = mount(world);
    const seen: (string | null)[] = [];
    store.subscribe((s, before) => s.away !== before.away && seen.push(s.away));
    for (const state of [
      "connecting",
      "lost",
      "refused",
      "incompatible",
      "idle",
      "connected",
    ] as const) {
      world.hosts = [view({ state })];
      await settle(1000);
      expect(store.getState().away === null, state).toBe(state === "connected");
    }
    expect(seen.at(-1)).toBeNull();
    expect(seen.filter((s) => s === null)).toHaveLength(1);
  });

  it("shows the uncertain write, then Applied, only for their condition", async () => {
    const world = hostsOf(remote({ uncertain: { method: "project.edit", key: "c-1", sentAt: 1 } }));
    mount(world);
    await settle(0);
    expect(banner("uncertain")).toBe(
      "Sent before the connection dropped. LEMON will check it when Laptop is back.",
    );
    expect(banner("reconciled")).toBeUndefined();
    world.hosts = [
      remote({
        reconciled: {
          method: "project.edit",
          key: "c-1",
          outcome: "applied",
          kind: null,
          message: "",
          at: 5,
        },
      }),
    ];
    await settle(1000);
    expect(banner("uncertain")).toBeUndefined();
    expect(banner("reconciled")).toBe("Applied");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(banner("reconciled")).toBeUndefined();
  });

  it("shows the host's reason with Reload when the repeated write was refused", async () => {
    const world = hostsOf(
      remote({
        reconciled: {
          method: "project.edit",
          key: "c-1",
          outcome: "refused",
          kind: "stale",
          message: "The project changed since this client read it.",
          at: 9,
        },
      }),
    );
    const { host, store } = mount(world);
    await settle(0);
    await store.getState().connect();
    await store.getState().openProject(projectId);
    expect(banner("reconciled")).toBe("The project changed since this client read it.");
    const opens = host.of("project.open").length;
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await settle(0);
    expect(host.of("project.open").length).toBe(opens + 1);
    expect(banner("reconciled")).toBeUndefined();
  });

  it("disables Reload with the away sentence while the host is away", async () => {
    const world = hostsOf(
      remote({
        state: "lost",
        reconciled: {
          method: "m",
          key: "k",
          outcome: "refused",
          kind: "stale",
          message: "No.",
          at: 1,
        },
      }),
    );
    const { store } = mount(world);
    await settle(0);
    const reload = screen.getByRole("button", { name: "Reload" }) as HTMLButtonElement;
    expect(isOff(reload)).toBe(true);
    expect(reload.title).toBe(store.getState().away);
  });

  it("shows the refused text with Pair again and Retry", async () => {
    const world = hostsOf(remote({ state: "refused", reason: "key" }));
    const { host } = mount(world);
    await settle(0);
    const row = document.querySelector('[data-banner="refused"]') as HTMLElement;
    expect(banner("refused")).toBe(
      "Laptop did not prove the paired key. If LEMON on Laptop was reinstalled or rotated its key, pair again.",
    );
    expect(row.getAttribute("role")).toBe("alert");
    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    await settle(0);
    expect(host.of("hosts.connect")).toEqual([{ host: "h-0123456789abcdef" }]);
    fireEvent.click(within(row).getByRole("button", { name: "Pair again" }));
    await settle(0);
    expect(screen.getByRole("dialog", { name: "Pair Again" })).toBeTruthy();
  });

  it("shows the incompatible text with the host's protocol", async () => {
    const world = hostsOf(remote({ state: "incompatible", reason: "protocol", protocol: 2 }));
    mount(world);
    await settle(0);
    expect(banner("incompatible")).toBe(
      "Laptop speaks protocol 2. This LEMON speaks 1. Update the older one.",
    );
    expect(banner("refused")).toBeUndefined();
  });

  it("uses the host's own sentence when another host answered and no protocol is known", async () => {
    mount(
      hostsOf(
        remote({
          state: "incompatible",
          reason: "identity",
          protocol: null,
          detail: "Another host answered.",
        }),
      ),
    );
    await settle(0);
    expect(banner("incompatible")).toBe("Another host answered.");
  });

  it("shows the firewall hint only after 60 s of waiting", async () => {
    const waiting = (ago: number, extra: object = {}) =>
      remote({ state: "connecting", reason: "waiting", since: Date.now() - ago, ...extra });
    const world = hostsOf(waiting(58_000, { port: 47103 }));
    mount(world);
    await settle(0);
    expect(banner("waiting")).toBeUndefined();
    await settle(1000);
    expect(banner("waiting")).toBeUndefined();
    world.hosts = [waiting(61_000, { port: 47103 })];
    await settle(1000);
    expect(banner("waiting")).toBe(
      "If this computer has a firewall, allow TCP 47103 on the tailnet interface.",
    );
    world.hosts = [remote({ state: "connected" })];
    await settle(1000);
    expect(banner("waiting")).toBeUndefined();
  });

  it("says so when the port is unknown instead of inventing one", async () => {
    mount(hostsOf(remote({ state: "lost", reason: "waiting", since: Date.now() - 90_000 })));
    await settle(0);
    expect(banner("waiting")).toBe(
      "If this computer has a firewall, allow the TCP port used for pairing on the tailnet interface.",
    );
  });

  it("shows the clock note above 120 s of difference only", async () => {
    const world = hostsOf(remote({ clockOffsetMs: 120_000 }));
    mount(world);
    await settle(0);
    expect(banner("clock")).toBeUndefined();
    world.hosts = [remote({ clockOffsetMs: -5 * 60_000 })];
    await settle(1000);
    expect(banner("clock")).toBe("Laptop's clock differs by 5 min.");
    world.hosts = [remote({ clockOffsetMs: null })];
    await settle(1000);
    expect(banner("clock")).toBeUndefined();
  });

  it("shows the label as text, clipped with a tooltip", async () => {
    const label = "<b>x</b>".repeat(8);
    mount(hostsOf(remote({ label, state: "refused", reason: "key" })));
    await settle(0);
    const text = document.querySelector(
      '[data-banner="refused"] .hosts-banner-text',
    ) as HTMLElement;
    expect(text.textContent).toContain(label);
    expect(text.classList.contains("clip")).toBe(true);
    expect(text.title).toBe(text.textContent);
    expect(document.querySelector(".hosts-banners b")).toBeNull();
  });
});

describe("host restart", () => {
  async function setup() {
    const world = hostsOf(view());
    const made = mount(world);
    await settle(0);
    await made.store.getState().connect();
    await made.store.getState().openProject(projectId);
    await settle(1000);
    return { world, ...made };
  }
  const cycle = async (world: ReturnType<typeof hostsOf>) => {
    world.hosts = [view({ state: "lost" })];
    await settle(1000);
    world.started = world.started;
    world.hosts = [view({ state: "connected", since: Date.now(), lastConnected: Date.now() })];
    await settle(1000);
    await settle(0);
  };

  it("connects and reloads when hello reports a different started value", async () => {
    const { world, host } = await setup();
    const lists = host.of("project.list").length;
    const opens = host.of("project.open").length;
    world.started = 2;
    await cycle(world);
    expect(host.of("project.list").length).toBe(lists + 1);
    expect(host.of("project.open").length).toBe(opens + 1);
    const order = host.calls.map((c) => c.method);
    expect(order.lastIndexOf("project.list")).toBeLessThan(order.lastIndexOf("project.open"));
  });

  it("does not reload after a reconnect to the same process", async () => {
    const { world, host } = await setup();
    const opens = host.of("project.open").length;
    await cycle(world);
    expect(host.of("project.open").length).toBe(opens);
  });

  it("says hello again to a host that was away when the app started", async () => {
    const world = hostsOf(view({ state: "connecting" }));
    const { host, store } = mount(world);
    await settle(0);
    host.failNext(
      "hello",
      Object.assign(new Error("This computer is not connected."), { kind: "away" }),
    );
    await store.getState().connect();
    expect(store.getState().connection.status).toBe("error");
    world.hosts = [view({ state: "connected", since: Date.now() })];
    await settle(1000);
    await settle(0);
    expect(store.getState().connection.status).toBe("ready");
  });
});
