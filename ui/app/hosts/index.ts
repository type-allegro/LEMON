import type { Extension } from "../extensions";
import { HostsBanners } from "./Banners";
import { hostsCommands } from "./commands";
import { HostsOverlay } from "./Overlay";
import { HostsStatus } from "./Status";
import "./hosts.css";

/**
 * Remote hosts: the status item and host menu, the Add Host dialog and the banners of
 * docs/remote.md section 5. Everything is hidden when this build has no connection manager.
 */
export const hosts: Extension = {
  id: "hosts",
  commands: hostsCommands,
  menus: [{ label: "File", items: [{ command: "hosts.add" }] }],
  overlays: [HostsOverlay],
  status: [HostsStatus],
  banners: [HostsBanners],
};
