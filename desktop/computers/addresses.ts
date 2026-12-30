// How this computer names itself to another one, and where that one reaches it (docs/desktop.md
// section 10.9). Pure: the name and the interfaces are the system's, and the caller reads them.
import type { NetworkInterfaceInfo } from "node:os";

/** What the host takes as a name (docs/remote.md section 1), in bytes. */
const NAME_BYTES = 64;

/** The name the system has for this computer, cut between two characters to what the host takes. */
export function nameOf(hostname: string): string {
  let name = "";
  for (const letter of hostname.replace(/\p{Cc}/gu, "").trim()) {
    if (Buffer.byteLength(name + letter) > NAME_BYTES) break;
    name += letter;
  }
  return name.trim() || "LEMON";
}

/** 0 for an address of a tailnet, 1 for a private one, null for one that LEMON does not use. */
function rankOf(address: string): 0 | 1 | null {
  const [a = 0, b = 0] = address.split(".").map(Number);
  if (a === 100 && b >= 64 && b <= 127) return 0;
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 1;
  return null;
}

/**
 * An interface that containers or virtual machines of this computer use among themselves: Docker,
 * libvirt, LXC, Podman, VMware, VirtualBox, Hyper-V and WSL. Another computer does not reach it.
 */
const INSIDE =
  /^(?:docker\d*|br-[0-9a-f]+|veth\w*|virbr\d*|lxcbr\d*|lxdbr\d*|cni\d*|podman\d*|vmnet\d*|vboxnet\d*)$|vEthernet|VirtualBox|VMware|Hyper-V/i;

/**
 * The IPv4 addresses at which another computer can reach this one: those of a tailnet, then the
 * private ones, each in the order of the system. The private ones of an interface that only this
 * computer's own containers and virtual machines reach stand last, so that the first address is
 * one to type on another computer.
 */
export function addressesOf(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  const own = Object.entries(interfaces).flatMap(([name, list]) =>
    (list ?? [])
      .filter(({ family, internal }) => family === "IPv4" && !internal)
      .map(({ address }) => ({ address, inside: INSIDE.test(name) })),
  );
  const ranked = (rank: 0 | 1, inside?: boolean) =>
    own
      .filter((one) => rankOf(one.address) === rank && (inside ?? one.inside) === one.inside)
      .map(({ address }) => address);
  return [...new Set([...ranked(0), ...ranked(1, false), ...ranked(1, true)])];
}
