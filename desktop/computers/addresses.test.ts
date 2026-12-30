import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { addressesOf, nameOf } from "./addresses.ts";

const at = (address: string, more: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo =>
  ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: null,
    ...more,
  }) as NetworkInterfaceInfo;
const LOOPBACK = { lo: [at("127.0.0.1", { internal: true })] };

describe("the addresses of an offer", () => {
  it("are those of a tailnet before the private ones", () => {
    const interfaces = {
      ...LOOPBACK,
      eth0: [at("192.168.1.4"), at("fe80::1", { family: "IPv6" } as object)],
      wlan0: [at("10.0.0.7")],
      tailscale0: [at("100.64.1.7"), at("fd7a::1", { family: "IPv6" } as object)],
      docker0: [at("172.17.0.1")],
    };
    expect(addressesOf(interfaces)).toEqual([
      "100.64.1.7",
      "192.168.1.4",
      "10.0.0.7",
      "172.17.0.1",
    ]);
  });

  it("have the private ones last that only containers and virtual machines of this computer reach", () => {
    const interfaces = {
      ...LOOPBACK,
      "br-3f9a1c2b7d10": [at("172.19.0.1")],
      docker0: [at("172.17.0.1")],
      "vEthernet (WSL (Hyper-V firewall))": [at("172.28.96.1")],
      virbr0: [at("192.168.122.1")],
      wlp2s0: [at("192.168.0.2")],
      "VMware Network Adapter VMnet8": [at("192.168.44.1")],
      bridge: [at("10.1.0.1")],
    };
    expect(addressesOf(interfaces)).toEqual([
      "192.168.0.2",
      "10.1.0.1",
      "172.19.0.1",
      "172.17.0.1",
      "172.28.96.1",
      "192.168.122.1",
      "192.168.44.1",
    ]);
    // A tailnet is one by its address, whatever its interface is called.
    expect(addressesOf({ docker0: [at("172.17.0.1")], utun4: [at("100.64.1.7")] })).toEqual([
      "100.64.1.7",
      "172.17.0.1",
    ]);
  });

  it("are none with a loopback alone, or without an interface", () => {
    expect(addressesOf(LOOPBACK)).toEqual([]);
    expect(addressesOf({})).toEqual([]);
    expect(addressesOf({ eth0: undefined })).toEqual([]);
  });

  it("are none that the host does not take", () => {
    const others = [
      "169.254.3.4",
      "8.8.8.8",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "127.0.0.2",
    ];
    expect(addressesOf({ eth0: others.map((address) => at(address)) })).toEqual([]);
    const edges = ["100.64.0.0", "100.127.255.255", "172.16.0.1", "172.31.0.1"];
    expect(addressesOf({ eth0: edges.map((address) => at(address)) })).toEqual(edges);
  });

  it("name an address once", () => {
    expect(addressesOf({ a: [at("10.0.0.1")], b: [at("10.0.0.1")] })).toEqual(["10.0.0.1"]);
  });
});

describe("the name of this computer", () => {
  it("is the one the system has", () => {
    expect(nameOf("DESKTOP-7F2")).toBe("DESKTOP-7F2");
    expect(nameOf(" laptop.local\n")).toBe("laptop.local");
  });

  it("is cut to 64 bytes, and never inside a character", () => {
    expect(nameOf("a".repeat(80))).toBe("a".repeat(64));
    // Three bytes each.
    expect(nameOf("가".repeat(30))).toBe("가".repeat(21));
    expect(nameOf(`${"a".repeat(62)}🍋`)).toBe("a".repeat(62));
    expect(nameOf(`${"a".repeat(63)} b`)).toBe("a".repeat(63));
  });

  it("is LEMON where the system has none", () => {
    for (const none of ["", "  ", "\u0000\u0007"]) expect(nameOf(none)).toBe("LEMON");
  });
});
