// Typed facade over the host client for the journal methods (docs/extension.md section 22.1).
import type { HostClient } from "./client";
import type { JournalMethod, JournalMethods } from "./shared/journal";

export class Journal {
  constructor(private readonly client: HostClient) {}

  call<M extends JournalMethod>(
    method: M,
    params: JournalMethods[M]["params"],
    timeoutMs?: number,
  ): Promise<JournalMethods[M]["result"]> {
    return this.client.call(method, params as Record<string, unknown>, timeoutMs) as Promise<
      JournalMethods[M]["result"]
    >;
  }
}

let changeCounter = 0;

/** A client change ID (docs/protocol.md alphabet). One per user action; repeat it on a retry. */
export function newChangeId(): string {
  changeCounter += 1;
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${changeCounter}`;
}
