// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { Inspector } from "../panels/Inspector";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureInfo, fixtureStates } from "../testing";
import type { Reconciled } from "../../remote";
import { HostsBanners } from "./Banners";
import { HostsStatus } from "./Status";
import { hostsOf, projectId, script, settle, stubBrowser, view } from "./support";

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const lab = fixtureStates["frame-lab"];
const node = lab.blueprint.nodes.find((n) => n.kind === "resolver")!;
const renamed = "Renamed while away";
const awayText = "The host is not connected.";
const uncertain = { method: "project.edit", key: "change-1", sentAt: 1 };

/** The reply of main to a write in flight when the link drops, or to one that was never sent. */
function away(withUncertain: boolean) {
  return Object.assign(new Error(awayText), {
    kind: "away",
    data: { host: "local", state: "lost", ...(withUncertain ? { uncertain } : {}) },
  });
}
const outcome = (over: Partial<Reconciled>): Reconciled => ({
  method: "project.edit",
  key: "change-1",
  outcome: "applied",
  kind: null,
  message: "The request was applied.",
  at: 7,
  ...over,
});

async function setup() {
  const world = hostsOf(view());
  const host = createFakeHost();
  script(host, world);
  // What the host has stored. The window reads it again with project.open.
  let stored = structuredClone(lab);
  host.on("project.open", () => structuredClone(stored));
  const env: AppEnv = {
    host,
    info: { platform: "test", version: "0", osSandbox: true },
    windowAction: vi.fn(),
    download: vi.fn(),
  };
  const store = createAppStore(env);
  store.setState({ connection: { status: "ready", info: fixtureInfo } });
  render(
    <AppProvider store={store} commands={createCommands(store)}>
      <HostsBanners />
      <HostsStatus />
      <Inspector />
    </AppProvider>,
  );
  await settle(0);
  await act(async () => {
    await store.getState().openProject(projectId);
  });
  act(() => store.getState().select([node.id]));
  const title = () => screen.getByLabelText("Title") as HTMLInputElement;
  const banners = () =>
    [...document.querySelectorAll("[data-banner]")].map(
      (r) =>
        [
          r.getAttribute("data-banner"),
          r.querySelector(".hosts-banner-text")!.textContent,
        ] as const,
    );
  const banner = (id: string) => banners().find(([key]) => key === id)?.[1];
  /** Types a new title and presses Enter. The host answers with `error`. */
  async function rename(error: Error) {
    host.failNext("project.edit", error);
    fireEvent.change(title(), { target: { value: renamed } });
    fireEvent.keyDown(title(), { key: "Enter" });
    await settle(0);
  }
  /** The host stores the repeated write, as main does after the next hello. */
  const hostStores = (apply: boolean) => {
    if (apply) {
      stored = structuredClone(lab);
      stored.blueprint.revision += 1;
      stored.blueprint.nodes.find((n) => n.id === node.id)!.title = renamed;
    }
  };
  const alerts = () =>
    within(document.body)
      .queryAllByRole("alert")
      .map((a) => a.textContent);
  return { world, host, store, title, banner, rename, hostStores, alerts };
}
const status = () => screen.getByRole("button", { name: /Connected|Lost/ }).textContent;

describe("a write that was sent before the link dropped", () => {
  it("shows no error next to its control and adds no notice; the banner says what happens next", async () => {
    const t = await setup();
    // Main has stored the write as uncertain before it sent it, and the link is lost now.
    t.world.hosts = [view({ state: "lost", uncertain })];
    await t.rename(away(true));
    expect(t.alerts()).toEqual([]);
    expect(t.store.getState().notices).toEqual([]);
    expect(t.title().getAttribute("aria-invalid")).toBeNull();
    expect(t.banner("uncertain")).toBe(
      "Sent before the connection dropped. LEMON will check it when This computer is back.",
    );
    // The window read the link at once: it does not say Connected for a call that says it is not.
    expect(status()).toMatch(/Lost/);
    expect(t.store.getState().uncertainWrites).toBe(1);
  });

  it("applied: the field shows the stored value, the Applied banner is all that is left", async () => {
    const t = await setup();
    t.world.hosts = [view({ state: "lost", uncertain })];
    await t.rename(away(true));
    expect(t.title().value).toBe(renamed);
    t.hostStores(true);
    t.world.hosts = [view({ state: "connected", reconciled: outcome({}) })];
    await settle(1000);
    expect(t.title().value).toBe(renamed);
    expect(t.alerts()).toEqual([]);
    expect(t.store.getState().notices).toEqual([]);
    expect(t.banner("uncertain")).toBeUndefined();
    expect(t.banner("reconciled")).toBe("Applied");
    expect(t.store.getState().project?.blueprint.nodes.find((n) => n.id === node.id)?.title).toBe(
      renamed,
    );
    expect(t.store.getState().uncertainWrites).toBe(0);
  });

  it.each([
    ["refused", outcome({ outcome: "refused", kind: "stale", message: "The project changed." })],
    [
      "unknown",
      outcome({ outcome: "unknown", message: "The host was removed before it answered." }),
    ],
  ])(
    "%s: the host's reason is the banner and the field shows the stored value",
    async (_name, note) => {
      const t = await setup();
      t.world.hosts = [view({ state: "lost", uncertain })];
      await t.rename(away(true));
      t.world.hosts = [view({ state: "connected", reconciled: note })];
      await settle(1000);
      expect(t.banner("reconciled")).toBe(note.message);
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(t.title().value).toBe(node.title);
      expect(t.alerts().filter((a) => a === awayText)).toEqual([]);
      expect(t.store.getState().notices).toEqual([]);
    },
  );

  it("a field the user typed into again while it waited keeps the new text", async () => {
    const t = await setup();
    t.world.hosts = [view({ state: "lost", uncertain })];
    await t.rename(away(true));
    fireEvent.change(t.title(), { target: { value: "Something else" } });
    t.world.hosts = [view({ state: "connected", reconciled: outcome({ outcome: "refused" }) })];
    await settle(1000);
    expect(t.title().value).toBe("Something else");
  });

  it("a form that saved it closes without an error", async () => {
    const t = await setup();
    t.world.hosts = [view({ state: "lost", uncertain })];
    const fields = within(screen.getByRole("region", { name: "Fields" }));
    fireEvent.click(fields.getByRole("button", { name: "Add field" }));
    fireEvent.change(fields.getByLabelText("Field name"), { target: { value: "limit" } });
    t.host.failNext("project.edit", away(true));
    fireEvent.click(fields.getByRole("button", { name: "Save" }));
    await settle(0);
    expect(fields.queryByRole("form")).toBeNull();
    expect(t.alerts()).toEqual([]);
    expect(t.store.getState().notices).toEqual([]);
  });
});

describe("a write that was never sent", () => {
  it("is still an error next to its control and a notice", async () => {
    const t = await setup();
    t.world.hosts = [view({ state: "lost" })];
    await t.rename(away(false));
    expect(t.alerts()).toEqual([awayText]);
    expect(t.title().getAttribute("aria-invalid")).toBe("true");
    expect(t.store.getState().notices.map((n) => n.text)).toEqual([awayText]);
    expect(t.store.getState().uncertainWrites).toBe(0);
    expect(t.banner("uncertain")).toBeUndefined();
  });
});

describe("the state of the link", () => {
  it("is read at once when a call is answered away, not at the next poll", async () => {
    const t = await setup();
    expect(status()).toMatch(/Connected/);
    const asked = t.host.of("hosts.list").length;
    t.world.hosts = [view({ state: "lost" })];
    await t.rename(away(false));
    expect(t.host.of("hosts.list").length).toBeGreaterThan(asked);
    expect(status()).toMatch(/Lost/);
    expect(t.store.getState().away).toMatch(/is not connected/);
  });
});
