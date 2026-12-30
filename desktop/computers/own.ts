// The connections to the host of this computer for what the main process carries (docs/inside.md section
// 9.3). A connection serves one request at a time, so each request has one for itself: the wait for
// calls holds no answer, and a slow call no other. None of them is one the page asks on.
import type { LemonMethod, Params, Result } from "../../shared/host.ts";
import type { HostClient } from "../host/client.ts";

export type OwnConnection = Pick<HostClient, "call" | "close">;

/** How many stay open for the next request: that of the wait, and one for an answer. */
const KEPT = 2;

export class OwnHost {
  private readonly connect: () => OwnConnection;
  private readonly open = new Set<OwnConnection>();
  private idle: OwnConnection[] = [];

  constructor(connect: () => OwnConnection) {
    this.connect = connect;
  }

  /** Rejects with a HostError. */
  async ask<M extends LemonMethod>(
    method: M,
    params: Params<M>,
    timeoutMs: number,
  ): Promise<Result<M>> {
    const connection = this.idle.pop() ?? this.connect();
    this.open.add(connection);
    try {
      const answer = connection.call(method, params as Record<string, unknown>, timeoutMs);
      return (await answer) as Result<M>;
    } finally {
      this.back(connection);
    }
  }

  /** Closes what is open, and waits for no answer. The next request opens one again. */
  async close(): Promise<void> {
    const connections = [...this.open];
    this.open.clear();
    this.idle = [];
    await Promise.all(connections.map((connection) => connection.close(true)));
  }

  private back(connection: OwnConnection): void {
    // It was closed meanwhile.
    if (!this.open.has(connection)) return;
    if (this.idle.length < KEPT) return void this.idle.push(connection);
    this.open.delete(connection);
    void connection.close(true);
  }
}
