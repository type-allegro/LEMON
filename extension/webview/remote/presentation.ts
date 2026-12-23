// The words of a desktop session (docs/extension.md section 15.4, remote-connected-*.png and
// remote-reconnecting-*.png): the link state, the events received, the clock, the away time and
// the uncertain write, all from the window's HostView. Times of desktop are shifted by the clock
// offset (docs/remote.md section 6), so every time is shown in the person's own time.
import type { HostView, SessionWindowState } from "../../src/shared/messages";
import { timeOfDay } from "../../src/shared/time";
import { currentLanguage, t } from "../l10n";

type Uncertain = NonNullable<NonNullable<SessionWindowState["selected"]>["uncertain"]>;

/** A host other than this computer. */
export function isRemote(host: string): boolean {
  return host !== "local";
}

/**
 * Desktop does not answer now: every write control is off (section 15.4). A desktop that was
 * never connected is down too; this computer never is.
 */
export function linkDown(host: HostView | undefined | null): boolean {
  return !!host && isRemote(host.id) && host.state !== "connected";
}

/** The link was connected and is lost: the banner, the lost marker and `Last known`. */
export function linkLost(host: HostView | undefined | null): boolean {
  return !!host && isRemote(host.id) && host.state !== "connected" && host.lostAt !== null;
}

/** A time of this computer with seconds (`3:31:07 PM`), in the one time format of every page. */
export function clockTime(at: number): string {
  return timeOfDay(at, currentLanguage(), { seconds: true });
}

/** A time desktop reported, in the person's time: desktop's clock minus the offset. */
export function desktopTime(at: number, host: Pick<HostView, "clockOffsetMs">): string {
  return clockTime(at - (host.clockOffsetMs ?? 0));
}

/** `14 s`, `2 min`, `1 h 5 min`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t("remote.duration.seconds", { seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("remote.duration.minutes", { minutes });
  return t("remote.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** The `State` line: `Connected · 23 ms`, `Reconnecting · lost 14 s ago`, `Refused: pair again`. */
export function stateText(host: HostView, now: number): string {
  switch (host.state) {
    case "connected":
      return host.rttMs === null
        ? t("remote.state.connected")
        : t("remote.state.connectedRtt", { ms: host.rttMs });
    case "lost":
      return reconnecting(now - (host.lostAt ?? now));
    case "connecting":
      return host.lostAt !== null ? reconnecting(now - host.lostAt) : t("remote.state.connecting");
    default:
      return t(`remote.state.${host.state}`);
  }
}

/**
 * `Reconnecting · lost 14 s ago`, a duration as the Clock line writes one, not `0:14`, which
 * reads as a time of day (N-P2-14); within the first second `Reconnecting · lost just now`.
 */
function reconnecting(away: number): string {
  return away < 1000
    ? t("remote.state.reconnectingNow")
    : t("remote.state.reconnecting", { ago: duration(away) });
}

/** The `Events` line: `all 412 received, last 15:31:04` or `412 received, more waiting on desktop`. */
export function eventsText(host: HostView): string {
  const { received, waiting, last } = host.events;
  if (waiting || linkDown(host)) return t("remote.events.waiting", { count: received });
  if (received === 0 || last === null) return t("remote.events.none");
  return t("remote.events.all", { count: received, time: desktopTime(last, host) });
}

/** The `Clock` line: `desktop is 2 s ahead, shown in your time` (display only). */
export function clockText(host: HostView): string {
  const offset = host.clockOffsetMs;
  if (offset === null) return t("remote.clock.unknown");
  const size = Math.abs(offset);
  if (size > 120_000) return t("remote.clock.differs", { minutes: Math.round(size / 60_000) });
  if (size < 1000) return t("remote.clock.same");
  return t(offset > 0 ? "remote.clock.ahead" : "remote.clock.behind", { offset: duration(size) });
}

/** The first line of the lost banner: `Lost desktop at 15:31:07. Retrying in 4 s, attempt 3.` */
export function bannerText(host: HostView): string {
  const time = clockTime(host.lostAt ?? 0);
  const attempt = host.attempt ?? 1;
  const seconds = Math.ceil((host.retryInMs ?? 0) / 1000);
  return host.state === "lost" && seconds > 0
    ? t("remote.banner.lost", { time, seconds, attempt })
    : t("remote.banner.retrying", { time, attempt });
}

/** The note of a write sent as the link dropped: `Your Approve at 15:31:05 was sent before …`. */
export function uncertainText(uncertain: Uncertain): string {
  const time = clockTime(uncertain.sentAt);
  if (uncertain.method === "approval.decide") {
    const deny = uncertain.decision === "deny" || uncertain.decision === "denyStop";
    return t(deny ? "remote.uncertain.deny" : "remote.uncertain.approve", { time });
  }
  return t("remote.uncertain.other", { time });
}

/**
 * The same note in the rail's CONNECTION region, where the card's sentence would take five lines:
 * `Approve sent before the drop · checking` (N3-P2-10). The sentence is its tooltip.
 */
export function uncertainShort(uncertain: Uncertain): string {
  if (uncertain.method === "approval.decide") {
    const deny = uncertain.decision === "deny" || uncertain.decision === "denyStop";
    return t(deny ? "remote.uncertain.short.deny" : "remote.uncertain.short.approve");
  }
  return t("remote.uncertain.short.other");
}

/**
 * What desktop did with that write once it was back, for the `Back at …` marker: `Your answer sent
 * before the drop was applied on desktop.`, or why it was not (an answer to an approval or a
 * question; any other write is a request).
 */
export function reconciledText(reconciled: NonNullable<HostView["reconciled"]>): string {
  const what =
    reconciled.method === "approval.decide" || reconciled.method === "question.answer"
      ? "Answer"
      : "Request";
  return reconciled.outcome === "applied"
    ? t(`remote.reconciled.applied${what}`)
    : t(`remote.reconciled.refused${what}`, { reason: reconciled.reason ?? "" });
}

/**
 * A desktop folder for one header line (section 15.4): past `max` characters the middle parts
 * become `…`, the start (`~`, `/tmp`, `C:`) and as many last parts as fit stay.
 */
export function shortFolder(path: string, max = 32): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  const lead = parts[0] === "" ? 2 : 1;
  const head = parts.slice(0, lead).join("/");
  const rest = parts.slice(lead);
  if (rest.length < 2) return path;
  const tail = [rest[rest.length - 1]!];
  for (let i = rest.length - 2; i > 0; i--) {
    const longer = [rest[i]!, ...tail];
    if (`${head}/…/${longer.join("/")}`.length > max) break;
    tail.unshift(rest[i]!);
  }
  return `${head}/…/${tail.join("/")}`;
}

/** A folder on desktop as its row and header name it: the home folder written as `~`. */
export function desktopFolder(root: string): string {
  const unix = root.replace(/\\/g, "/");
  const home = unix.match(/^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\/Users\/[^/]+)(?=\/|$)/);
  return home ? "~" + unix.slice(home[0].length) : unix;
}

/**
 * Whether `root` on desktop is a home folder, a folder above one or the root of a drive. None is a
 * project (section 10.5), but an older LEMON made workspaces of them, and a person can work there.
 */
export function holdsHome(root: string): boolean {
  const folder = desktopFolder(root).replace(/(?<=.)\/+$/, "");
  return /^(?:~|\/|\/root|\/home|\/Users|[A-Za-z]:|[A-Za-z]:\/Users)$/.test(folder);
}
