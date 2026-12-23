// @vitest-environment jsdom
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasController, CanvasProps } from "../../contract";
import { createCommands } from "../commands";
import { AppProvider } from "../context";
import { Shell } from "../Shell";
import { createAppStore, type AppEnv } from "../store";
import { createFakeHost, fixtureInfo, fixtureStates, hostError } from "../testing";
import { hostsOf, remote, script, stubBrowser, view, type World } from "./support";

vi.mock("../../canvas", () => ({
  BlueprintCanvas: forwardRef<CanvasController, CanvasProps>(function Mock(props, ref) {
    useImperativeHandle(ref, () => ({
      fit: vi.fn(),
      zoomBy: vi.fn(),
      reveal: vi.fn(),
      center: () => ({ x: 0, y: 0 }),
    }));
    return <div data-testid="canvas">{props.blueprint.nodes.length} nodes</div>;
  }),
}));

const lab = fixtureStates["frame-lab"];
const hex64 = /[0-9a-f]{64}/i;

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The whole window over a scripted manager. `remote` hello answers say what the host says of itself. */
async function mount(world: World, options: { unsupported?: boolean; remoteHello?: boolean } = {}) {
  const host = createFakeHost(undefined, {
    ...fixtureInfo,
    // A key in hex, as the host reports it in hello. No one can read or compare it by eye.
    host: "ab".repeat(32),
    remote: options.remoteHello ?? false,
  });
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
  const commands = createCommands(store);
  render(
    <AppProvider store={store} commands={commands}>
      <Shell />
    </AppProvider>,
  );
  await act(async () => {
    await store.getState().connect();
    await store.getState().openProject(lab.blueprint.id);
  });
  return { host, store, commands, world };
}

const field = () => screen.getByRole("button", { name: /Command Field/ });
const fieldText = () => field().textContent?.trim();
const side = () => screen.getByRole("complementary", { name: "Project" });

describe("the host of the open project", () => {
  const laptop = remote({ label: "Laptop", fingerprint: "1A2B-3C4D-5E6F-7A8B" });
  const name = lab.blueprint.name;

  it("is named after the project in the command field: <project> / <host label>", async () => {
    await mount({ ...hostsOf(view(), laptop), current: laptop.ref }, { remoteHello: true });
    await waitFor(() => expect(fieldText()).toBe(`${name} / Laptop`));
    expect(field().getAttribute("aria-label")).toBe(`${name} / Laptop, Command Field`);
  });

  it("keeps <project> / LEMON for this computer's own host", async () => {
    await mount(hostsOf(view(), laptop));
    await waitFor(() => expect(side().textContent).toContain("This computer"));
    expect(fieldText()).toBe(`${name} / LEMON`);
  });

  it("keeps <project> / LEMON when this build has no remote hosts", async () => {
    await mount(hostsOf(view()), { unsupported: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fieldText()).toBe(`${name} / LEMON`);
    expect(side().querySelector(".side-host")).toBeNull();
  });

  it("changes with the host that is selected, and stays while that host is away", async () => {
    const world = { ...hostsOf(view(), laptop), current: laptop.ref };
    await mount(world, { remoteHello: true });
    await waitFor(() => expect(fieldText()).toBe(`${name} / Laptop`));
    world.hosts = [view(), { ...laptop, state: "lost" }];
    await waitFor(
      () =>
        expect(screen.getByRole("group", { name: "Host messages" }).textContent).toMatch(
          /not connected/,
        ),
      {
        timeout: 3000,
      },
    );
    expect(fieldText()).toBe(`${name} / Laptop`);
  });

  it("is the heading of the project list, and the list holds only projects", async () => {
    await mount({ ...hostsOf(view(), laptop), current: laptop.ref }, { remoteHello: true });
    await waitFor(() => expect(side().textContent).toContain("Laptop"));
    const label = side().querySelector(".side-host")!;
    expect(label.textContent).toBe("Laptop");
    expect(label.getAttribute("title")).toBe("Laptop (1A2B-3C4D-5E6F-7A8B)");
    const list = within(side()).getByRole("list", { name: "Projects" });
    expect(label.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent?.trim()),
    ).toEqual([expect.stringContaining(lab.blueprint.name)]);
    expect(list.textContent).not.toContain("Laptop");
  });

  it("shows no 64-digit host key in the window: not in the title bar, the list, nor any tooltip", async () => {
    await mount({ ...hostsOf(view(), laptop), current: laptop.ref }, { remoteHello: true });
    await waitFor(() => expect(side().textContent).toContain("Laptop"));
    const key = "ab".repeat(32);
    expect(document.body.textContent).not.toContain(key);
    for (const el of document.querySelectorAll("[title], [aria-label], [aria-description]"))
      expect(
        ["title", "aria-label", "aria-description"].map((a) => el.getAttribute(a) ?? "").join(" "),
      ).not.toMatch(hex64);
  });
});

describe("New Project when the current host goes away", () => {
  const studio = remote({ label: "Studio", fingerprint: "1A2B-3C4D-5E6F-7A8B" });

  it("is off in the sidebar, the File menu and Ctrl+N, and on again with the host", async () => {
    const world = { ...hostsOf(view(), studio), current: studio.ref };
    const { store } = await mount(world, { remoteHello: true });
    const button = () => within(side()).getByRole("button", { name: "New Project" });
    await waitFor(() => expect(side().textContent).toContain("Studio"));
    expect(button().getAttribute("aria-disabled")).toBeNull();

    world.hosts = [view(), { ...studio, state: "lost" }];
    await waitFor(() => expect(button().getAttribute("aria-disabled")).toBe("true"), {
      timeout: 3000,
    });
    const reason = button().getAttribute("title")!;
    expect(reason).toMatch(
      /^Studio is not connected\. Showing what was loaded at \d\d:\d\d:\d\d\. Changes are disabled\.$/,
    );
    expect(store.getState().away).toBe(reason);
    fireEvent.click(button());
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    expect(store.getState().dialog).toBeNull();

    world.hosts = [view(), studio];
    await waitFor(() => expect(button().getAttribute("aria-disabled")).toBeNull(), {
      timeout: 3000,
    });
    fireEvent.click(button());
    expect(store.getState().dialog).toEqual({ kind: "newProject" });
  });
});
