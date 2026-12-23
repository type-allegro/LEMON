import type { Bridge, HostClient, HostError, HostMethods, Method } from "../contract";
import type { BridgeReply, ClientErrorKind } from "../remote";

const kinds: ReadonlySet<string> = new Set<ClientErrorKind>([
  "invalid",
  "not_found",
  "stale",
  "conflict",
  "unsupported",
  "damaged",
  "internal",
  "away",
  "refused",
  "incompatible",
  "unconfirmed",
]);

/** Turns anything into an Error that carries an error kind. An unknown kind becomes `internal`. */
export function asHostError(reason: unknown): HostError {
  const source = reason instanceof Error ? reason : new Error(String(reason));
  const kind = (source as { kind?: unknown }).kind;
  if (typeof kind === "string" && kinds.has(kind)) return source as HostError;
  return Object.assign(source, { kind: "internal" as const });
}

export function isHostError(reason: unknown): reason is HostError {
  return reason instanceof Error && kinds.has((reason as { kind?: string }).kind ?? "");
}

/** The Error for a refused request, from the reply the bridge resolved with. */
function refusal(reply: Extract<BridgeReply, { ok: false }>): HostError {
  const { message, kind, data } = reply.error;
  return Object.assign(new Error(String(message)), {
    kind: kinds.has(kind) ? kind : ("internal" as const),
    ...(data === undefined ? {} : { data }),
  });
}

/** Wraps the preload bridge as a client typed by the protocol. Rejections always carry `kind`. */
export function createHost(bridge: Bridge): HostClient {
  return {
    async call<M extends Method>(
      method: M,
      params: HostMethods[M][0],
      options?: Parameters<HostClient["call"]>[2],
    ) {
      let reply: BridgeReply;
      try {
        reply = await bridge.call(method, params as Record<string, unknown>, options);
      } catch (reason) {
        throw asHostError(reason);
      }
      if (!reply || typeof reply !== "object") throw asHostError("The host bridge gave no reply.");
      if (reply.ok) return reply.result as HostMethods[M][1];
      throw refusal(reply);
    },
  };
}
