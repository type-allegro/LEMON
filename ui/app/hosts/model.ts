/** Pure text and rules of the hosts area. Every sentence here is from docs/remote.md section 5. */
import type { ConnectionState, HostView } from "../../remote";
import { formatTime } from "../store";

export const unavailable = "Remote hosts are not available in this build.";
export const checking = "LEMON is still checking whether remote hosts are available.";
export const localLabel = "This computer";

export const stateWord: Record<ConnectionState, string> = {
  idle: "Disconnected",
  connecting: "Connecting",
  connected: "Connected",
  lost: "Lost",
  refused: "Refused",
  incompatible: "Incompatible",
};

/** The name shown for a host. The local host is always "This computer". Never compared. */
export const labelOf = (view: Pick<HostView, "local" | "label">) =>
  view.local ? localLabel : view.label;

/**
 * The name that goes with `hosts.pairBegin` when a host is paired again. Making a code is stateless:
 * the name is only checked, and main refuses a name that a host already has, which is the label
 * Pair Again keeps. So the code is asked for under a name nothing uses, and `hosts.pairFinish`
 * names the host that is replaced.
 */
export function codeName(labels: readonly string[]) {
  const used = new Set(labels.map((label) => label.toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? "pair-again" : `pair-again-${n}`;
    if (!used.has(name)) return name;
  }
}

/**
 * Why Connect does nothing for this host now, or null when it starts a connection. Only a
 * disconnected host (idle) is connected by hand (docs/remote.md section 4). A lost host is
 * dialed again by the manager itself, after a backoff of at most 5 s; a refused or incompatible
 * host is started again with Retry.
 */
export function connectBlock(view: HostView): string | null {
  const label = labelOf(view);
  switch (view.state) {
    case "idle":
      return null;
    case "connecting":
      return `${label} is already connecting.`;
    case "connected":
      return `${label} is already connected.`;
    case "lost":
      return `${label} lost its connection. LEMON connects again by itself.`;
    case "refused":
    case "incompatible":
      return `${label} did not connect. Use Retry to try again.`;
  }
}

/** Local wall-clock time of day, for example 14:02:11. */
export function clock(ms: number) {
  return formatTime(ms).slice(11);
}

function stamp(ms: number) {
  return formatTime(ms);
}

/** The status item's tooltip: what the host reported about itself, nothing else. */
export function tooltipOf(view: HostView) {
  return [
    `${labelOf(view)}: ${stateWord[view.state]}`,
    `Fingerprint: ${view.fingerprint}`,
    ...(view.os ? [`OS: ${view.os}`] : []),
    ...(view.version ? [`Version: ${view.version}`] : []),
    `Last connected: ${view.lastConnected === null ? "never" : stamp(view.lastConnected)}`,
    ...(view.detail ? [view.detail] : []),
  ].join("\n");
}

/** Shown and handed to the store while the current host cannot be reached. */
export function awaySentence(view: HostView, loadedAt: number | null) {
  const label = labelOf(view);
  return loadedAt === null
    ? `${label} is not connected. Changes are disabled.`
    : `${label} is not connected. Showing what was loaded at ${clock(loadedAt)}. Changes are disabled.`;
}

/** The notice after pairing when the new host did not connect. It goes when the host connects or is removed. */
export const pairedNotConnected = (label: string) =>
  `${label} is paired but not connected. Open the host menu to connect or remove it.`;

export const uncertainText = (view: HostView) =>
  `Sent before the connection dropped. LEMON will check it when ${labelOf(view)} is back.`;

export const refusedText = (view: HostView) =>
  `${labelOf(view)} did not prove the paired key. If LEMON on ${labelOf(view)} was reinstalled or rotated its key, pair again.`;

/** The host's own sentence when it reported no protocol number (another host answered). */
export const incompatibleText = (view: HostView) =>
  view.protocol === null
    ? view.detail
    : `${labelOf(view)} speaks protocol ${view.protocol}. This LEMON speaks 1. Update the older one.`;

export const waitingLimitMs = 60_000;
export const clockLimitMs = 120_000;

/** Connecting or lost for longer than 60 s with nobody dialing in. `now` is client time. */
export function waitingLong(view: HostView, now: number) {
  return (
    (view.state === "connecting" || view.state === "lost") &&
    (view.reason === null || view.reason === "waiting") &&
    now - view.since > waitingLimitMs
  );
}

/** The firewall hint. The port is only known when the host view or this session's pairing has it. */
export function waitingText(port: number | undefined) {
  const where = port === undefined ? "the TCP port used for pairing" : `TCP ${port}`;
  return `If this computer has a firewall, allow ${where} on the tailnet interface.`;
}

/** Whole minutes of clock difference when it is above 120 s, otherwise null. */
export function clockMinutes(view: HostView) {
  const offset = view.clockOffsetMs;
  return offset !== null && Math.abs(offset) > clockLimitMs
    ? Math.round(Math.abs(offset) / 60_000)
    : null;
}

export const clockText = (view: HostView, minutes: number) =>
  `${labelOf(view)}'s clock differs by ${minutes} min.`;

/** A name that is safe to paste into PowerShell and sh, or null when none exists. */
export function shellName(name: string) {
  if (/^[A-Za-z0-9._-]+$/.test(name)) return name;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  if (!name.includes("'")) return `'${name}'`;
  if (!/["$`\\]/.test(name)) return `"${name}"`;
  return null;
}

/** The command for the host computer, as docs/remote.md section 2 gives it. */
export function pairCommand(name: string, code: string) {
  return `lemon-host pair add --name ${shellName(name) ?? "<label>"} --code ${code}`;
}
