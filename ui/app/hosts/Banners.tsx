import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useApp, useAppStore } from "../context";
import { ReasonButton } from "../reason";
import { useController, useHosts } from "./hooks";
import {
  clockMinutes,
  clockText,
  incompatibleText,
  refusedText,
  uncertainText,
  waitingLong,
  waitingText,
} from "./model";

function Row({
  id,
  text,
  level,
  alert,
  children,
}: {
  id: string;
  text: string;
  level: "warn" | "fail" | "info";
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={"hosts-banner hosts-banner-" + level}
      role={alert ? "alert" : "status"}
      data-banner={id}
    >
      <span className="clip hosts-banner-text" title={text}>
        {text}
      </span>
      {children}
    </div>
  );
}

function Action({
  label,
  reason,
  onClick,
}: {
  label: string;
  reason?: string | null;
  onClick(): void;
}) {
  return (
    <ReasonButton type="button" className="button flat" reason={reason} onClick={onClick}>
      {label}
    </ReasonButton>
  );
}

/**
 * The banners slot: one wrapper with one row per condition of docs/remote.md section 5 that holds
 * for the current host now. It renders nothing when none does.
 */
export function HostsBanners() {
  const controller = useController();
  const app = useAppStore();
  const away = useApp((s) => s.away);
  const hosts = useHosts((s) => s.hosts);
  const current = useHosts((s) => s.current);
  const now = useHosts((s) => s.now);
  const dismissed = useHosts((s) => s.dismissed);
  const ports = useHosts((s) => s.ports);
  const view = hosts.find((h) => h.ref === current);
  if (!view) return null;

  const list: ReactNode[] = [];
  if (view.state !== "connected" && away) {
    list.push(<Row key="away" id="away" level="warn" text={away} />);
  }
  if (view.uncertain) {
    list.push(<Row key="uncertain" id="uncertain" level="warn" text={uncertainText(view)} />);
  } else if (view.reconciled && !dismissed.includes(`${view.ref}:${view.reconciled.at}`)) {
    const note = view.reconciled;
    const key = `${view.ref}:${note.at}`;
    const applied = note.outcome === "applied";
    list.push(
      <Row
        key="reconciled"
        id="reconciled"
        level={applied ? "info" : "fail"}
        text={applied ? "Applied" : note.message}
      >
        {!applied && (
          <Action
            label="Reload"
            reason={away}
            onClick={() => {
              controller.dismiss(key);
              void app.getState().reload();
            }}
          />
        )}
        <button
          type="button"
          className="icon-button"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => controller.dismiss(key)}
        >
          <X size={13} aria-hidden />
        </button>
      </Row>,
    );
  }
  if (view.state === "refused") {
    list.push(
      <Row key="refused" id="refused" level="fail" alert text={refusedText(view)}>
        {!view.local && (
          <Action label="Pair again" onClick={() => controller.openAgain(view.ref)} />
        )}
        <Action label="Retry" onClick={() => void controller.connect(view.ref)} />
      </Row>,
    );
  }
  if (view.state === "incompatible") {
    list.push(
      <Row key="incompatible" id="incompatible" level="fail" alert text={incompatibleText(view)}>
        <Action label="Retry" onClick={() => void controller.connect(view.ref)} />
      </Row>,
    );
  }
  if (waitingLong(view, now)) {
    const port = view.port ?? ports[view.ref];
    list.push(<Row key="waiting" id="waiting" level="warn" text={waitingText(port)} />);
  }
  const minutes = clockMinutes(view);
  if (minutes !== null) {
    list.push(<Row key="clock" id="clock" level="info" text={clockText(view, minutes)} />);
  }
  if (!list.length) return null;
  return (
    <div className="hosts-banners" role="group" aria-label="Host messages">
      {list}
    </div>
  );
}
