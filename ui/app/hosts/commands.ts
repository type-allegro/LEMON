import type { Command } from "../commands";
import type { AppStore } from "../store";
import { controllerFor } from "./controller";
import { checking, connectBlock, labelOf, unavailable } from "./model";

/**
 * Commands over the current host, so every item of the host menu is also in the command field.
 * `reason` is read when a tooltip is shown, so it follows the state.
 */
export function hostsCommands(store: AppStore): Command[] {
  const c = controllerFor(store);
  const support = () => c.state.getState().support;
  const view = () => c.current();
  const notify = (message: string | null) => {
    if (message) store.getState().notify("error", message);
  };

  /** A command that needs a supported build and a current host that passes `rule`. */
  function make(
    id: string,
    title: string,
    rule: ((v: NonNullable<ReturnType<typeof view>>) => string | null) | null,
    run: (v: NonNullable<ReturnType<typeof view>>) => void | Promise<void>,
  ): Command {
    const why = (): string | null => {
      if (support() === "no") return unavailable;
      if (support() === "unknown") return checking;
      const v = view();
      if (!v) return "No host is selected.";
      return rule ? rule(v) : null;
    };
    return {
      id,
      title,
      keys: [],
      run: () => {
        const v = view();
        if (!why() && v) return run(v);
      },
      enabled: () => why() === null,
      get reason() {
        return why() ?? undefined;
      },
    };
  }

  return [
    make("hosts.add", "Add Host", null, () => c.openAdd()),
    make("hosts.menu", "Switch Host", null, () => c.setMenu(true)),
    make("hosts.connect", "Connect Host", connectBlock, async (v) =>
      notify(await c.connect(v.ref)),
    ),
    make(
      "hosts.disconnect",
      "Disconnect Host",
      (v) => (v.state === "idle" ? `${labelOf(v)} is already disconnected.` : null),
      async (v) => notify(await c.disconnect(v.ref)),
    ),
    make(
      "hosts.retry",
      "Retry Host Connection",
      (v) =>
        v.state === "refused" || v.state === "incompatible"
          ? null
          : "Retry is for a refused or incompatible host. LEMON retries a lost connection by itself.",
      async (v) => notify(await c.connect(v.ref)),
    ),
    make(
      "hosts.pairAgain",
      "Pair Host Again",
      (v) => (v.local ? "This computer's own host has no pairing." : null),
      (v) => c.openAgain(v.ref),
    ),
    make(
      "hosts.remove",
      "Remove Host…",
      (v) => (v.local ? "This computer's own host cannot be removed." : null),
      (v) => c.askRemove(v.ref),
    ),
  ];
}
