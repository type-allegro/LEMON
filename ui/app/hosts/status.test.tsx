// @vitest-environment jsdom
import { formatTime } from "../store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { mergeMenus, menus } from "../commands";
import { fixtureInfo, hostError } from "../testing";
import { hosts } from "./index";
import { codeName, connectBlock, stateWord } from "./model";
import { hostsOf, mount, projectId, remote, settle, setHidden, stubBrowser, view } from "./support";

beforeEach(() => stubBrowser());
afterEach(() => {
  cleanup();
  setHidden(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const polls = (host: ReturnType<typeof mount>["host"]) => host.of("hosts.list").length;

describe("availability", () => {
  beforeEach(() => void vi.useFakeTimers());

  it("renders nothing and stops asking when hosts.list is unsupported", async () => {
    const { host, store, command } = mount(hostsOf(view()), { unsupported: true });
    await settle(0);
    await settle(10_000);
    expect(polls(host)).toBe(1);
    expect(store.getState().hostShown).toBe(false);
    expect(screen.queryByRole("button", { name: /Connected|Connecting/ })).toBeNull();
    expect(document.querySelector(".hosts-banners")).toBeNull();
    for (const id of ["hosts.add", "hosts.menu", "hosts.connect", "hosts.remove"]) {
      expect(command(id).enabled()).toBe(false);
      expect(command(id).reason).toBe("Remote hosts are not available in this build.");
    }
  });

  it("asks once, shows the host and polls every second without overlapping requests", async () => {
    const world = hostsOf(view());
    const { host, store, command } = mount(world);
    expect(command("hosts.add").enabled()).toBe(false);
    await settle(0);
    expect(store.getState().hostShown).toBe(true);
    expect(polls(host)).toBe(1);
    await settle(3000);
    expect(polls(host)).toBe(4);
    expect(command("hosts.add").enabled()).toBe(true);
  });

  it("never has two hosts.list requests in flight", async () => {
    const { host } = mount(hostsOf(view()));
    await settle(0);
    expect(polls(host)).toBe(1);
    const release = host.hold("hosts.list");
    await settle(1000);
    expect(polls(host)).toBe(2);
    // The second request has not been answered, so no third one is made.
    await settle(5000);
    expect(polls(host)).toBe(2);
    release();
    await settle(0);
    await settle(1000);
    expect(polls(host)).toBe(3);
  });

  it("polls five times slower while the window is hidden", async () => {
    const visible = mount(hostsOf(view()));
    await settle(0);
    await settle(10_000);
    expect(polls(visible.host)).toBe(11);
    cleanup();

    setHidden(true);
    const hidden = mount(hostsOf(view()));
    await settle(0);
    await settle(10_000);
    expect(polls(hidden.host)).toBe(3);
    setHidden(false);
    await settle(1000);
    expect(polls(hidden.host)).toBe(4);
  });

  it("turns changes on when the app's hello is answered, and an older list cannot turn them off", async () => {
    const world = hostsOf(view({ state: "connecting", lastConnected: null }));
    const { host, store, command } = mount(world);
    await settle(0);
    expect(store.getState().away).toMatch(/is not connected/);
    // The next list is asked for while the host is still connecting, and its answer is late.
    let late: (reply: {
      hosts: (typeof world)["hosts"];
      current: (typeof world)["current"];
    }) => void = () => {};
    host.on("hosts.list", () => new Promise((resolve) => void (late = resolve)));
    await settle(1000);
    expect(polls(host)).toBe(2);
    // The host connects and answers the app's hello.
    world.hosts = [view()];
    await act(() => store.getState().connect());
    expect(store.getState().away).toBeNull();
    expect(command("file.new").enabled()).toBe(true);
    // The late answer still says connecting. It changes nothing, and a new list is asked for.
    host.on("hosts.list", () => ({ hosts: structuredClone(world.hosts), current: world.current }));
    late({ hosts: [view({ state: "connecting", lastConnected: null })], current: "local" });
    await settle(0);
    expect(polls(host)).toBe(3);
    expect(store.getState().away).toBeNull();
    expect(command("file.new").enabled()).toBe(true);
    // A list that was asked for after the hello does decide.
    world.hosts = [view({ state: "lost", reason: "dropped" })];
    await settle(1000);
    expect(store.getState().away).toMatch(/is not connected/);
    expect(command("file.new").enabled()).toBe(false);
  });

  it("says Connecting for a host that was reached until the window's own hello is answered", async () => {
    const { host, store, command } = mount(hostsOf(view()), { connecting: true });
    const release = host.hold("hello");
    void store.getState().connect();
    await settle(0);
    // The manager has reached the host, the window has not yet: no command works, so no Connected.
    expect(screen.getByRole("button", { name: /Connecting/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Connected/ })).toBeNull();
    expect(command("file.new").enabled()).toBe(false);
    release();
    await settle(0);
    expect(screen.getByRole("button", { name: /Connected/ })).toBeTruthy();
    expect(command("file.new").enabled()).toBe(true);
  });

  it("says Connecting after a hello that was refused while the host was starting, and says hello again", async () => {
    const world = hostsOf(view({ state: "connecting" }));
    const { host, store, command } = mount(world, { connecting: true });
    // The window is up before its host: the manager refuses the first hello.
    let refuse = 2;
    host.on("hello", () => {
      if (refuse-- > 0)
        throw Object.assign(new Error("This computer is not connected."), { kind: "away" });
      return { ...fixtureInfo, started: 1 };
    });
    await act(() => store.getState().connect());
    await settle(0);
    expect(store.getState().connection.status).toBe("error");
    expect(screen.getByRole("button", { name: /Connecting/ })).toBeTruthy();
    // The manager reaches the host. The window has no answer of its own yet: no Connected.
    world.hosts = [view()];
    await settle(1000);
    expect(store.getState().connection.status).toBe("error");
    expect(screen.getByRole("button", { name: /Connecting/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Connected/ })).toBeNull();
    expect(command("file.new").enabled()).toBe(false);
    // The next poll says hello again, and only its answer turns the word and the commands.
    await settle(1000);
    expect(store.getState().connection.status).toBe("ready");
    expect(screen.getByRole("button", { name: /Connected/ })).toBeTruthy();
    expect(command("file.new").enabled()).toBe(true);
  });

  it("stops polling and gives the host text back when it is unmounted", async () => {
    const { host, store, rendered } = mount(hostsOf(view()));
    await settle(0);
    rendered.unmount();
    await settle(5000);
    expect(polls(host)).toBe(1);
    expect(store.getState().hostShown).toBe(false);
  });

  it("is a File menu item", () => {
    expect(mergeMenus(menus, [hosts]).find((m) => m.label === "File")!.items).toContainEqual({
      command: "hosts.add",
    });
    expect(hosts.id).toBe("hosts");
  });
});

describe("status item", () => {
  const states = ["idle", "connecting", "connected", "lost", "refused", "incompatible"] as const;

  it("shows a symbol, a word and a tooltip for each state", async () => {
    const shapes = new Set<string>();
    for (const state of states) {
      const detail = `Detail for ${state}.`;
      const since = Date.now();
      const world = hostsOf(
        view({
          state,
          detail,
          fingerprint: "AAAA-BBBB-CCCC-DDDD",
          lastConnected: since,
          os: "OS-1",
          version: "3.2.1",
        }),
      );
      const { rendered } = mount(world);
      await settle(0);
      const button = screen.getByRole("button", {
        name: new RegExp(`This computer\\s*${stateWord[state]}`),
      });
      const symbol = button.querySelector("svg.hosts-symbol");
      expect(symbol, state).toBeTruthy();
      expect(symbol!.getAttribute("aria-hidden")).toBe("true");
      shapes.add([...symbol!.classList].find((c) => c.startsWith("lucide-")) ?? "");
      const tip = button.getAttribute("title")!;
      expect(tip).toContain("This computer");
      expect(tip).toContain(stateWord[state]);
      expect(tip).toContain("AAAA-BBBB-CCCC-DDDD");
      expect(tip).toContain("OS-1");
      expect(tip).toContain("3.2.1");
      expect(tip).toContain(formatTime(since));
      expect(tip).toContain(detail);
      rendered.unmount();
      cleanup();
    }
    expect(shapes.size).toBe(6);
  });

  it("says never when the host has not connected and omits what it did not report", async () => {
    mount(hostsOf(view({ state: "idle", lastConnected: null, os: null, version: null })));
    await settle(0);
    const tip = screen.getByRole("button", { name: /Disconnected/ }).getAttribute("title")!;
    expect(tip).toContain("Last connected: never");
    expect(tip).not.toContain("OS:");
    expect(tip).not.toContain("Version:");
  });

  it("shows a 64-byte label and markup characters as clipped text", async () => {
    for (const label of ["W".repeat(64), "<img src=x onerror=alert(1)>&amp;"]) {
      const { rendered } = mount(hostsOf(remote({ label })));
      await settle(0);
      const item = screen.getByRole("button", { name: /Connected/ });
      const text = item.querySelector(".hosts-label")!;
      expect(text.textContent).toBe(label);
      expect(text.classList.contains("clip")).toBe(true);
      expect(item.getAttribute("title")).toContain(label);
      expect(item.querySelector("img")).toBeNull();
      fireEvent.keyDown(item, { key: "Enter" });
      await settle(0);
      const row = await screen.findByRole("menuitem", { name: new RegExp("Connected") });
      expect(row.querySelector(".hosts-host-label")!.textContent).toBe(label);
      expect(row.querySelector(".hosts-host-label")!.classList.contains("clip")).toBe(true);
      expect(document.querySelector("img")).toBeNull();
      rendered.unmount();
      cleanup();
    }
  });
});

async function openMenu(command: (id: string) => { run(): unknown }) {
  await settle(0);
  void command("hosts.menu").run();
  await settle(0);
  return (await screen.findAllByRole("menu"))[0]!;
}
async function openRow(label: string | RegExp) {
  const row = await screen.findByRole("menuitem", { name: label });
  fireEvent.keyDown(row, { key: "ArrowRight" });
  await settle(0);
  return screen.findAllByRole("menu").then((all) => all.at(-1)!);
}

describe("host menu", () => {
  const laptop = remote({ label: "Laptop", state: "lost" });
  const world = () => hostsOf(view(), laptop);

  it("opens from the status item and lists every host with its state", async () => {
    const { host } = mount(world());
    await settle(0);
    const item = screen.getByRole("button", { name: /This computer\s*Connected/ });
    fireEvent.keyDown(item, { key: "Enter" });
    await settle(0);
    const menu = (await screen.findAllByRole("menu"))[0]!;
    const rows = within(menu).getAllByRole("menuitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("This computer"),
      expect.stringContaining("Laptop"),
      "Add host…",
    ]);
    expect(rows[0]!.textContent).toContain("Connected");
    expect(rows[1]!.textContent).toContain("Lost");
    expect(host.of("hosts.select")).toEqual([]);
  });

  it("selects another host, closes the project and loads that host's list", async () => {
    const w = world();
    const { host, store, command } = mount(w);
    await settle(0);
    await store.getState().openProject(projectId);
    expect(store.getState().project).not.toBeNull();
    const listsBefore = host.of("project.list").length;
    const pollsBefore = polls(host);
    await openMenu(command);
    const sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Use this host" }));
    await settle(0);
    expect(host.of("hosts.select")).toEqual([{ host: laptop.ref }]);
    expect(store.getState().project).toBeNull();
    expect(host.of("project.list").length).toBe(listsBefore + 1);
    expect(polls(host)).toBeGreaterThan(pollsBefore);
    const order = host.calls.map((c) => c.method);
    expect(order.lastIndexOf("hosts.select")).toBeLessThan(order.lastIndexOf("project.list"));
  });

  it("disables Use this host for the current host with a reason", async () => {
    const { command } = mount(world());
    await openMenu(command);
    const sub = await openRow(/This computer/);
    const use = within(sub).getByRole("menuitem", { name: "Use this host" });
    expect(use.getAttribute("aria-disabled")).toBe("true");
    expect(use.getAttribute("title")).toBe("This is already the current host.");
  });

  it("calls Connect for a disconnected host and Disconnect for a connected one", async () => {
    const idle = remote({ ref: "h-aaaaaaaaaaaaaaaa", label: "Idle", state: "idle" });
    const { host, command } = mount(hostsOf(view(), idle));
    await openMenu(command);
    let sub = await openRow(/Idle/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Connect" }));
    await settle(0);
    expect(host.of("hosts.connect")).toEqual([{ host: idle.ref }]);

    void command("hosts.menu").run();
    await settle(0);
    sub = await openRow(/This computer/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Disconnect" }));
    await settle(0);
    expect(host.of("hosts.disconnect")).toEqual([{ host: "local" }]);
  });

  it("offers Retry only for a refused or incompatible host", async () => {
    const refused = remote({ state: "refused", reason: "key" });
    const { host, command } = mount(hostsOf(view(), refused));
    await openMenu(command);
    let sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Retry" }));
    await settle(0);
    expect(host.of("hosts.connect")).toEqual([{ host: refused.ref }]);
    cleanup();

    const lost = mount(hostsOf(view(), remote({ state: "lost" })));
    await openMenu(lost.command);
    sub = await openRow(/Laptop/);
    const retry = within(sub).getByRole("menuitem", { name: "Retry" });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.getAttribute("title")).toMatch(/refused or incompatible/);
  });

  it("disables Pair again and Remove for this computer's host", async () => {
    const { command } = mount(world());
    await openMenu(command);
    const sub = await openRow(/This computer/);
    for (const name of ["Pair again…", "Remove…"]) {
      const item = within(sub).getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.getAttribute("title")).toBeTruthy();
    }
  });

  it("asks once before removing, names the host and says its projects stay there", async () => {
    const w = world();
    const { host, command } = mount(w);
    await openMenu(command);
    let sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Remove…" }));
    await settle(0);
    const dialog = await screen.findByRole("dialog", { name: "Remove Host" });
    const question = within(dialog).getByTestId("remove-question").textContent!;
    expect(question).toContain("Laptop");
    expect(question).toContain("Its projects stay on that computer.");
    expect(host.of("hosts.unpair")).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle(0);
    expect(host.of("hosts.unpair")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();

    void command("hosts.menu").run();
    await settle(0);
    sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Remove…" }));
    await settle(0);
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Remove Host" })).getByRole("button", {
        name: "Remove",
      }),
    );
    await settle(0);
    expect(host.of("hosts.unpair")).toEqual([{ host: laptop.ref }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the manager's refusal of a menu action and keeps the host listed", async () => {
    const w = hostsOf(view(), remote({ state: "idle" }));
    const { host, store, command } = mount(w);
    host.on("hosts.connect", () => {
      throw hostError("invalid", "The host list is full.");
    });
    await openMenu(command);
    const sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Connect" }));
    await settle(0);
    expect(store.getState().notices.map((n) => n.text)).toContain("The host list is full.");
  });

  it("opens Pair again and Add host dialogs from the menu", async () => {
    const { command } = mount(world());
    await openMenu(command);
    const sub = await openRow(/Laptop/);
    fireEvent.click(within(sub).getByRole("menuitem", { name: "Pair again…" }));
    await settle(0);
    const again = await screen.findByRole("dialog", { name: "Pair Again" });
    expect((within(again).getByLabelText("Name") as HTMLInputElement).value).toBe("Laptop");
    expect((within(again).getByLabelText("Name") as HTMLInputElement).readOnly).toBe(true);
    fireEvent.click(within(again).getByRole("button", { name: "Cancel" }));
    await settle(0);

    void command("hosts.menu").run();
    await settle(0);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add host…" }));
    await settle(0);
    expect(await screen.findByRole("dialog", { name: "Add Host" })).toBeTruthy();
  });

  it("has a command for each action on the current host, disabled with a reason", async () => {
    const { host, command } = mount(hostsOf(view({ state: "refused", reason: "key" })));
    await settle(0);
    expect(command("hosts.connect").enabled()).toBe(false);
    expect(command("hosts.connect").reason).toBe(
      "This computer did not connect. Use Retry to try again.",
    );
    expect(command("hosts.disconnect").enabled()).toBe(true);
    expect(command("hosts.retry").enabled()).toBe(true);
    expect(command("hosts.pairAgain").reason).toBe("This computer's own host has no pairing.");
    expect(command("hosts.remove").reason).toBe("This computer's own host cannot be removed.");
    await command("hosts.retry").run();
    await settle(0);
    expect(host.of("hosts.connect")).toEqual([{ host: "local" }]);
    await command("hosts.disconnect").run();
    expect(host.of("hosts.disconnect")).toEqual([{ host: "local" }]);
  });
});

describe("Connect", () => {
  // docs/remote.md section 4: only a disconnected host is connected by hand. A lost host is dialed
  // again by the manager itself after a backoff of at most 5 s, so Connect has nothing to start.
  const states = [
    ["connecting", "Laptop is already connecting."],
    ["connected", "Laptop is already connected."],
    ["lost", "Laptop lost its connection. LEMON connects again by itself."],
  ] as const;

  it("names the reason for each state in which it has nothing to start", () => {
    for (const [state, reason] of states) expect(connectBlock(remote({ state }))).toBe(reason);
    expect(connectBlock(remote({ state: "idle" }))).toBeNull();
    expect(connectBlock(remote({ state: "refused" }))).toBe(
      "Laptop did not connect. Use Retry to try again.",
    );
    expect(connectBlock(remote({ state: "incompatible" }))).toBe(
      "Laptop did not connect. Use Retry to try again.",
    );
  });

  it("is off with that reason as a command, and does not ask the manager", async () => {
    for (const [state, reason] of states) {
      const { host, command } = mount(hostsOf(remote({ state })));
      await settle(0);
      expect(command("hosts.connect").enabled(), state).toBe(false);
      expect(command("hosts.connect").reason, state).toBe(reason);
      await command("hosts.connect").run();
      expect(host.of("hosts.connect"), state).toEqual([]);
      cleanup();
    }
    const idle = mount(hostsOf(remote({ state: "idle" })));
    await settle(0);
    expect(idle.command("hosts.connect").enabled()).toBe(true);
    await idle.command("hosts.connect").run();
    expect(idle.host.of("hosts.connect")).toEqual([{ host: "h-0123456789abcdef" }]);
  });

  it("says why when the list is older than the host: a click that would do nothing is answered", async () => {
    const made = mount(hostsOf(view(), remote({ state: "lost" })));
    await settle(0);
    expect(await made.controller.connect("h-0123456789abcdef")).toBe(
      "Laptop lost its connection. LEMON connects again by itself.",
    );
    expect(made.host.of("hosts.connect")).toEqual([]);
    // Retry of a refused host still goes to the manager.
    made.controller.state.setState({
      hosts: [view(), remote({ state: "refused", reason: "key" })],
    });
    expect(await made.controller.connect("h-0123456789abcdef")).toBeNull();
    expect(made.host.of("hosts.connect")).toEqual([{ host: "h-0123456789abcdef" }]);
  });

  it("shows no Connect item for a lost host: its menu offers Disconnect, and Retry is off with a reason", async () => {
    const { command } = mount(hostsOf(view(), remote({ state: "lost" })));
    await openMenu(command);
    const sub = await openRow(/Laptop/);
    expect(within(sub).queryByRole("menuitem", { name: "Connect" })).toBeNull();
    expect(within(sub).getByRole("menuitem", { name: "Disconnect" })).toBeTruthy();
    const retry = within(sub).getByRole("menuitem", { name: "Retry" });
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(retry.getAttribute("title")).toMatch(/LEMON retries a lost connection by itself/);
  });
});

describe("the name for a code", () => {
  it("is free of every label, ignoring case", () => {
    expect(codeName([])).toBe("pair-again");
    expect(codeName(["This computer", "Studio"])).toBe("pair-again");
    expect(codeName(["Pair-Again", "pair-again-2"])).toBe("pair-again-3");
  });
});
