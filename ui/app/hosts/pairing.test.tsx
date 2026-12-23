// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { hostError, isOff } from "../testing";
import { hostsOf, mount, remote, settle, stubBrowser, view, type World } from "./support";

const code = "lemonc1" + "ab".repeat(42);
const hostCode = "lemonh1" + "cd".repeat(50);
const writeText = vi.fn(async (_text: string) => {});

beforeEach(() => {
  vi.useFakeTimers();
  stubBrowser();
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(world: World = hostsOf(view())) {
  const made = mount(world);
  made.host.on("hosts.pairBegin", (p) => ({
    code,
    fingerprint: "AAAA-1111-BBBB-2222",
    address: p.address,
    port: p.port ?? 47100,
  }));
  made.host.on("hosts.pairFinish", (p) => {
    const added = remote({
      label: p.name,
      ref: "h-fedcba9876543210",
      fingerprint: "9F8E-7D6C-5B4A-3921",
    });
    world.hosts = [...world.hosts, added];
    return added;
  });
  return { world, ...made };
}

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

async function open(made: ReturnType<typeof setup>) {
  await settle(0);
  void made.command("hosts.add").run();
  await settle(0);
  await settle(0);
  return screen.getByRole("dialog", { name: "Add Host" });
}

describe("Add Host", () => {
  it("opens from its command and offers the addresses the app returned", async () => {
    const made = setup();
    await open(made);
    const select = field("Address") as unknown as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["100.64.0.7", "192.168.1.5"]);
    expect(select.value).toBe("100.64.0.7");
    expect(made.host.of("hosts.addresses")).toHaveLength(1);
    expect(isOff(screen.getByRole("button", { name: "Make code" }))).toBe(true);
    expect(screen.getByRole("button", { name: "Make code" }).title).toBe("Type a name first.");
  });

  it("walks both steps and shows the code, the command, then the host's fingerprint", async () => {
    const made = setup();
    await open(made);
    type("Name", "  laptop ");
    type("Port", "47105");
    click("Make code");
    await settle(0);
    expect(made.host.of("hosts.pairBegin")).toEqual([
      { name: "laptop", address: "100.64.0.7", port: 47105 },
    ]);
    expect(screen.getByTestId("client-code").textContent).toBe(code);
    expect(screen.getByTestId("host-command").textContent).toBe(
      `lemon-host pair add --name laptop --code ${code}`,
    );
    expect(screen.getByText("AAAA-1111-BBBB-2222")).toBeTruthy();

    click("Copy code");
    await settle(0);
    expect(writeText).toHaveBeenCalledWith(code);
    expect(screen.getByText("Copied")).toBeTruthy();
    click("Copy command");
    await settle(0);
    expect(writeText).toHaveBeenLastCalledWith(`lemon-host pair add --name laptop --code ${code}`);

    click("Next");
    expect(screen.getByText(/Step 2 of 2/)).toBeTruthy();
    expect(isOff(screen.getByRole("button", { name: "Finish" }))).toBe(true);
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: ` ${hostCode}\n` } });
    click("Finish");
    await settle(0);
    await settle(0);
    expect(made.host.of("hosts.pairFinish")).toEqual([{ name: "laptop", code: hostCode }]);
    expect(made.host.of("hosts.connect")).toEqual([{ host: "h-fedcba9876543210" }]);
    expect(screen.getByTestId("host-fingerprint").textContent).toBe("9F8E-7D6C-5B4A-3921");
    expect(screen.getByText(/Compare this fingerprint with the one the host printed/)).toBeTruthy();
    expect(made.store.getState().notices).toEqual([]);

    click("Done");
    await settle(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(made.store.getState().notices).toEqual([]);
  });

  it("shows main's refusal of step 1 next to the field and keeps what was typed", async () => {
    const made = setup();
    made.host.on("hosts.pairBegin", () => {
      throw hostError("invalid", "A host with this name already exists.");
    });
    await open(made);
    type("Name", "laptop");
    type("Port", "47105");
    click("Make code");
    await settle(0);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("A host with this name already exists.");
    expect(field("Name").getAttribute("aria-describedby")).toBe(alert.id);
    expect(field("Name").getAttribute("aria-invalid")).toBe("true");
    expect(field("Name").value).toBe("laptop");
    expect(field("Port").value).toBe("47105");
    expect(screen.queryByTestId("client-code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("refuses a port outside 1024 to 65535 without asking main", async () => {
    const made = setup();
    await open(made);
    type("Name", "laptop");
    type("Port", "80");
    click("Make code");
    await settle(0);
    expect(screen.getByRole("alert").textContent).toBe(
      "The port must be a whole number from 1024 to 65535.",
    );
    expect(made.host.of("hosts.pairBegin")).toEqual([]);
  });

  it("omits the port when it is left empty", async () => {
    const made = setup();
    await open(made);
    type("Name", "laptop");
    click("Make code");
    await settle(0);
    expect(made.host.of("hosts.pairBegin")).toEqual([{ name: "laptop", address: "100.64.0.7" }]);
  });

  it("shows main's refusal of step 2 next to the code and keeps the typed code", async () => {
    const made = setup();
    made.host.on("hosts.pairFinish", () => {
      throw hostError("invalid", "The pairing code has a typo. Copy it again.");
    });
    await open(made);
    type("Name", "laptop");
    click("Make code");
    await settle(0);
    click("Next");
    fireEvent.change(screen.getByLabelText("Host code"), {
      target: { value: hostCode.slice(0, 40) },
    });
    click("Finish");
    await settle(0);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("The pairing code has a typo. Copy it again.");
    expect(screen.getByLabelText("Host code").getAttribute("aria-describedby")).toBe(alert.id);
    expect((screen.getByLabelText("Host code") as HTMLTextAreaElement).value).toBe(
      hostCode.slice(0, 40),
    );
    expect(made.host.of("hosts.connect")).toEqual([]);
    // Typing again and finishing works from here.
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: hostCode } });
    made.host.on("hosts.pairFinish", () => remote({ ref: "h-fedcba9876543210", label: "laptop" }));
    click("Finish");
    await settle(0);
    await settle(0);
    expect(screen.getByTestId("host-fingerprint")).toBeTruthy();
  });

  it("cancels at each step without leaving anything and says nothing is paired", async () => {
    const made = setup();
    await open(made);
    click("Cancel");
    await settle(0);
    expect(screen.queryByRole("dialog")).toBeNull();

    void made.command("hosts.add").run();
    await settle(0);
    await settle(0);
    type("Name", "laptop");
    click("Make code");
    await settle(0);
    click("Next");
    expect(screen.getByText("Nothing is paired until you finish.")).toBeTruthy();
    click("Cancel");
    await settle(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(made.host.of("hosts.pairFinish")).toEqual([]);
    expect(made.host.of("hosts.unpair")).toEqual([]);
  });

  it("closes with Escape", async () => {
    const made = setup();
    await open(made);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await settle(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says what remains when the new host could not be connected and offers Remove", async () => {
    const made = setup();
    made.host.on("hosts.connect", () => {
      throw hostError("invalid", "Too many pending requests.");
    });
    await open(made);
    type("Name", "laptop");
    click("Make code");
    await settle(0);
    click("Next");
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: hostCode } });
    click("Finish");
    await settle(0);
    await settle(0);
    const result = screen.getByRole("region", { name: "Pairing result" });
    expect(within(result).getByRole("alert").textContent).toContain("Too many pending requests.");
    expect(within(result).getByRole("alert").textContent).toContain("The host stays paired.");
    // Closing leaves a notice, because the host is paired and not connected.
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await settle(0);
    expect(made.store.getState().notices.map((n) => n.text)).toEqual([
      "laptop is paired but not connected. Open the host menu to connect or remove it.",
    ]);
    // Once the host is connected the notice is no longer true, so it goes.
    made.world.hosts = made.world.hosts.map((h) =>
      h.label === "laptop" ? { ...h, state: "connected" } : h,
    );
    await settle(1000);
    expect(made.store.getState().notices).toEqual([]);
  });

  it("removes the new host from the last step", async () => {
    const made = setup();
    await open(made);
    type("Name", "laptop");
    click("Make code");
    await settle(0);
    click("Next");
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: hostCode } });
    click("Finish");
    await settle(0);
    await settle(0);
    click("Remove host");
    await settle(0);
    expect(made.host.of("hosts.unpair")).toEqual([{ host: "h-fedcba9876543210" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a name with markup and quote characters as text and quotes the command", async () => {
    const made = setup();
    await open(made);
    const name = `<img src=x onerror="alert(1)">`;
    type("Name", name);
    click("Make code");
    await settle(0);
    expect(screen.getByTestId("host-command").textContent).toBe(
      `lemon-host pair add --name '${name}' --code ${code}`,
    );
    expect(document.querySelector("img")).toBeNull();
    cleanup();
  });

  it("does not put an unquotable name into the command", async () => {
    const made = setup();
    await open(made);
    type("Name", `it's "$x"`);
    click("Make code");
    await settle(0);
    expect(screen.getByTestId("host-command").textContent).toBe(
      `lemon-host pair add --name <label> --code ${code}`,
    );
  });

  it("reports an address list the app refused", async () => {
    const made = setup();
    made.host.on("hosts.addresses", () => {
      throw hostError("internal", "No network interface can be used.");
    });
    await open(made);
    expect(screen.getByRole("alert").textContent).toBe("No network interface can be used.");
    type("Name", "laptop");
    const make = screen.getByRole("button", { name: "Make code" }) as HTMLButtonElement;
    expect(isOff(make)).toBe(true);
    expect(make.title).toBe("There is no address to use for pairing.");
  });
});

describe("Pair again", () => {
  it("keeps the name, replaces the old pairing and shows the new fingerprint", async () => {
    const world = hostsOf(view(), remote({ label: "Laptop", state: "refused", reason: "key" }));
    const made = setup(world);
    made.host.on("hosts.pairFinish", () =>
      remote({ label: "Laptop", fingerprint: "0000-1111-2222-3333" }),
    );
    await settle(0);
    void made.command("hosts.pairAgain").run();
    expect(made.command("hosts.pairAgain").enabled()).toBe(false);
    made.controller.openAgain("h-0123456789abcdef");
    await settle(0);
    await settle(0);
    expect(field("Name").value).toBe("Laptop");
    click("Make code");
    await settle(0);
    // Making the code is stateless and main refuses a name a host already has, so the code is
    // asked for under a name that nothing uses. The label is kept by pairFinish below.
    expect(made.host.of("hosts.pairBegin")).toEqual([
      { name: "pair-again", address: "100.64.0.7" },
    ]);
    expect(screen.getByTestId("host-command").textContent).toBe(
      `lemon-host pair add --name Laptop --code ${code}`,
    );
    click("Next");
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: hostCode } });
    click("Finish");
    await settle(0);
    await settle(0);
    expect(made.host.of("hosts.pairFinish")).toEqual([
      { name: "Laptop", code: hostCode, replace: true },
    ]);
    expect(screen.getByTestId("host-fingerprint").textContent).toBe("0000-1111-2222-3333");
  });

  async function again(made: ReturnType<typeof setup>) {
    await settle(0);
    made.controller.openAgain("h-0123456789abcdef");
    await settle(0);
    await settle(0);
    return screen.getByRole("dialog", { name: "Pair Again" });
  }
  const laptop = () => remote({ label: "Laptop", state: "refused", reason: "key" });

  it("makes a code for a host whose own name is taken: main's name check is not hit", async () => {
    const made = setup(hostsOf(view(), laptop()));
    // Main's answer for a name that a host has, as in desktop/link-state.cts.
    made.host.on("hosts.pairBegin", (p) => {
      if (p.name.toLowerCase() === "laptop" || p.name === "This computer")
        throw hostError("invalid", "A host with this name already exists.");
      return { code, fingerprint: "AAAA-1111-BBBB-2222", address: p.address, port: 47100 };
    });
    await again(made);
    click("Make code");
    await settle(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("client-code").textContent).toBe(code);
  });

  it("keeps the host and its pairing when it is cancelled after making a code", async () => {
    const made = setup(hostsOf(view(), laptop()));
    await again(made);
    click("Make code");
    await settle(0);
    click("Cancel");
    await settle(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(made.host.of("hosts.pairFinish")).toEqual([]);
    expect(made.host.of("hosts.unpair")).toEqual([]);
    expect(made.world.hosts.map((h) => h.label)).toEqual(["Local", "Laptop"]);
  });

  it("keeps the host and its pairing when the host's code is refused, and the typed code stays", async () => {
    const made = setup(hostsOf(view(), laptop()));
    made.host.on("hosts.pairFinish", () => {
      throw hostError("invalid", "The pairing code has a typo. Copy it again.");
    });
    await again(made);
    click("Make code");
    await settle(0);
    click("Next");
    fireEvent.change(screen.getByLabelText("Host code"), { target: { value: hostCode } });
    click("Finish");
    await settle(0);
    expect(screen.getByRole("alert").textContent).toBe(
      "The pairing code has a typo. Copy it again.",
    );
    expect(made.host.of("hosts.pairFinish")).toEqual([
      { name: "Laptop", code: hostCode, replace: true },
    ]);
    expect(made.host.of("hosts.unpair")).toEqual([]);
    expect(made.host.of("hosts.connect")).toEqual([]);
    expect(made.world.hosts.map((h) => h.label)).toEqual(["Local", "Laptop"]);
    expect((screen.getByLabelText("Host code") as HTMLTextAreaElement).value).toBe(hostCode);
  });
});
