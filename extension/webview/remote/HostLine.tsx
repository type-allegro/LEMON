// The host line of a desktop tab's header (docs/extension.md section 15.4): the Changes, Impact
// and Run pages of a desktop session say that they show desktop, and while its link is down that
// their writes are off. A tab of this computer shows no line.
import { t } from "../l10n";

export function HostLine({ host, down }: { host: string; down?: boolean }) {
  if (host === "local") return null;
  return (
    <p className={down ? "rm-host-line rm-host-down" : "rm-host-line"} role="note">
      <span
        className={`codicon codicon-${down ? "debug-disconnect" : "remote"}`}
        aria-hidden="true"
      />{" "}
      {t(down ? "remote.page.desktopDown" : "remote.page.desktop")}
    </p>
  );
}
