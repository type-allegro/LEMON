import { useApp } from "../context";
import { useHosts } from "./hooks";
import { labelOf, localLabel } from "./model";

export interface HostName {
  /** What the window calls the host: "This computer" or the name it was paired with. */
  label: string;
  /** Four groups of four, or null when the host list is not available. Show it where identity matters. */
  fingerprint: string | null;
}

/** The host that owns the project list and the open project. */
export interface Owner {
  label: string;
  fingerprint: string;
  /** This computer's own host. */
  local: boolean;
}

/**
 * The current host of `hosts.list`, or null while the list is not available (a build without a
 * connection manager, or before the first answer). It stays while the host is away: the project
 * that was loaded still belongs to it.
 */
export function useOwner(): Owner | null {
  const view = useHosts((s) =>
    s.support === "yes" ? s.hosts.find((h) => h.ref === s.current) : undefined,
  );
  return view ? { label: labelOf(view), fingerprint: view.fingerprint, local: view.local } : null;
}

/**
 * The name of the host the window is connected to. It comes from `hosts.list`, never from the
 * identity the host reports in `hello` (a key in hex that no one can read or compare by eye).
 */
export function useHostName(): HostName {
  const remote = useApp((s) => (s.connection.status === "ready" ? s.connection.info.remote : null));
  const view = useHosts((s) => s.hosts.find((h) => h.ref === s.current));
  if (remote === null) return { label: "", fingerprint: null };
  if (view) return { label: labelOf(view), fingerprint: view.fingerprint };
  return { label: remote ? "Remote host" : localLabel, fingerprint: null };
}
