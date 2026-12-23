import type { ReactNode } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleX,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import type { ConnectionState, HostView } from "../../remote";
import { useApp, useAppStore } from "../context";
import { offProps } from "../reason";
import type { Controller } from "./controller";
import { useController, useHosts } from "./hooks";
import { labelOf, stateWord, tooltipOf } from "./model";

/** A mark that differs by shape, so the state never depends on color. */
export function StateSymbol({ state }: { state: ConnectionState }) {
  const props = { size: 12, "aria-hidden": true, className: "hosts-symbol hosts-" + state };
  switch (state) {
    case "connected":
      return <CircleCheck {...props} />;
    case "connecting":
      return <LoaderCircle {...props} />;
    case "lost":
      return <TriangleAlert {...props} />;
    case "refused":
      return <CircleX {...props} />;
    case "incompatible":
      return <CircleAlert {...props} />;
    default:
      return <Circle {...props} />;
  }
}

function Item({
  disabled,
  reason,
  onSelect,
  children,
}: {
  disabled?: boolean;
  reason?: string;
  onSelect(): void;
  children: ReactNode;
}) {
  const off = disabled ? (reason ?? "Not available now.") : null;
  // An item that is off stays a stop of the keyboard, does nothing and gives its reason.
  return (
    <Menu.Item
      className="menu-item"
      {...offProps(off)}
      data-disabled={off ? "" : undefined}
      textValue={typeof children === "string" ? children : undefined}
      onSelect={(event) => {
        if (off) event.preventDefault();
        else onSelect();
      }}
    >
      {children}
    </Menu.Item>
  );
}

function reportTo(notify: (text: string) => void) {
  return async (job: Promise<string | null>) => {
    const message = await job;
    if (message) notify(message);
  };
}

/** One host of the menu: its state, and what can be done with it in a submenu. */
function HostRow({
  view,
  current,
  controller,
}: {
  view: HostView;
  current: boolean;
  controller: Controller;
}) {
  const store = useAppStore();
  const report = reportTo((text) => store.getState().notify("error", text));
  const label = labelOf(view);
  const idle = view.state === "idle";
  const retryable = view.state === "refused" || view.state === "incompatible";
  const own = "This computer's own host has no pairing.";
  return (
    <Menu.Sub>
      <Menu.SubTrigger className="menu-item hosts-host" title={tooltipOf(view)}>
        <span className="hosts-check" aria-hidden>
          {current && <Check size={12} />}
        </span>
        <span className="clip hosts-host-label">{label}</span>
        <StateSymbol state={view.state} />
        <span className="hosts-host-state">{stateWord[view.state]}</span>
        {current && <span className="visually-hidden">, current host</span>}
        <ChevronRight size={12} aria-hidden />
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent className="menu hosts-menu" sideOffset={2} alignOffset={-4}>
          <Item
            disabled={current}
            reason="This is already the current host."
            onSelect={() => void report(controller.select(view.ref))}
          >
            Use this host
          </Item>
          <Item
            onSelect={() =>
              void report(idle ? controller.connect(view.ref) : controller.disconnect(view.ref))
            }
          >
            {idle ? "Connect" : "Disconnect"}
          </Item>
          <Item
            disabled={!retryable}
            reason="Retry is for a refused or incompatible host. LEMON retries a lost connection by itself."
            onSelect={() => void report(controller.connect(view.ref))}
          >
            Retry
          </Item>
          <Item disabled={view.local} reason={own} onSelect={() => controller.openAgain(view.ref)}>
            Pair again…
          </Item>
          <Item
            disabled={view.local}
            reason="This computer's own host cannot be removed."
            onSelect={() => controller.askRemove(view.ref)}
          >
            Remove…
          </Item>
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  );
}

/** The status slot: the current host's label, state symbol and word. Activating it opens the host menu. */
export function HostsStatus() {
  const controller = useController();
  const support = useHosts((s) => s.support);
  const hosts = useHosts((s) => s.hosts);
  const current = useHosts((s) => s.current);
  const open = useHosts((s) => s.menuOpen);
  const connection = useApp((s) => s.connection.status);
  // The word is about this window. A host that was reached is still Connecting until the window's
  // own hello is answered, because every command waits for that answer: the bar never says
  // Connected while the commands say "Connect to the host first.". That holds while the hello is
  // on its way and after one that was refused because the host was still starting: the window
  // says hello again by itself.
  const shown = hosts.map((h: HostView): HostView =>
    h.ref === current && h.state === "connected" && connection !== "ready"
      ? { ...h, state: "connecting", detail: "Waiting for the host's answer to this window." }
      : h,
  );
  const view = shown.find((h) => h.ref === current);
  if (support !== "yes" || !view) return null;
  const label = labelOf(view);
  return (
    <Menu.Root modal={false} open={open} onOpenChange={controller.setMenu}>
      <Menu.Trigger asChild>
        <button type="button" className="hosts-status" title={tooltipOf(view)}>
          <span className="clip hosts-label">{label}</span>
          <StateSymbol state={view.state} />
          <span>{stateWord[view.state]}</span>
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="menu hosts-menu"
          side="top"
          align="end"
          sideOffset={4}
          onCloseAutoFocus={(e) => {
            // A dialog opened from the menu takes the focus itself.
            const { adding, removing } = controller.state.getState();
            if (adding || removing) e.preventDefault();
          }}
        >
          {shown.map((h: HostView) => (
            <HostRow key={h.ref} view={h} current={h.ref === current} controller={controller} />
          ))}
          <Menu.Separator className="menu-separator" />
          <Item onSelect={() => controller.openAdd()}>Add host…</Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
