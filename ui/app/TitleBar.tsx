import type { FocusEvent, ReactNode } from "react";
import * as Menubar from "@radix-ui/react-menubar";
import {
  Minus,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Redo2,
  Search,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { menus, type Command } from "./commands";
import { useApp, useAppStore, useCommands, useEnabled } from "./context";
import { useOwner } from "./hosts/name";
import { showChord } from "./keys";
import { offProps, ReasonButton } from "./reason";

export function LemonMark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden>
      <ellipse cx="12" cy="13" rx="9" ry="6.5" transform="rotate(-25 12 13)" fill="var(--lemon)" />
      <path d="M14.5 6.5c1.6-2 4.4-2.6 6-1.8-.6 2.2-2.6 3.6-5.4 3.4z" fill="var(--mint)" />
    </svg>
  );
}

function label(command: Command) {
  const key = command.keys[0];
  return key ? `${command.title} (${showChord(key)})` : command.title;
}

/** A button that runs one registered command and follows its enabled state. */
export function CommandButton({
  id,
  icon,
  text,
  pressed,
  className = "icon-button",
}: {
  id: string;
  icon: ReactNode;
  text?: string;
  pressed?: boolean;
  className?: string;
}) {
  const command = useCommands().find((c) => c.id === id);
  const enabled = useEnabled();
  if (!command) throw new Error("Unknown command " + id);
  const on = enabled(id);
  return (
    <ReasonButton
      type="button"
      className={className}
      aria-label={command.title}
      aria-pressed={pressed}
      title={label(command)}
      reason={on ? null : (command.reason ?? command.title + " is not available now.")}
      onClick={() => void command.run()}
    >
      {icon}
      {text && <span className="label">{text}</span>}
    </ReasonButton>
  );
}

/**
 * One item of a menu. An item that is off stays a stop of the keyboard, does nothing when chosen,
 * leaves the menu open and gives its reason as its description.
 */
function MenuEntry({ command, reason }: { command: Command; reason: string | null }) {
  return (
    <Menubar.Item
      className="menu-item"
      textValue={command.title}
      {...offProps(reason)}
      data-disabled={reason ? "" : undefined}
      onSelect={(event) => {
        if (reason) event.preventDefault();
        else void command.run();
      }}
    >
      <span>{command.title}</span>
      {command.keys[0] && <kbd>{showChord(command.keys[0])}</kbd>}
    </Menubar.Item>
  );
}

/**
 * The menu bar itself never keeps the focus: it hands it to the menu that is its Tab stop.
 *
 * Radix does that only when it takes the focus to come from the keyboard. A press on a menu item
 * counts for it as the start of a click on the bar, until a focus event inside the bar. When the
 * item opens the command field, the focus goes to the canvas afterwards and never back into the
 * bar, so the next Tab would rest on the bar: a stop without a name, where no key does anything.
 */
function passFocus(event: FocusEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget) return;
  const bar = event.currentTarget;
  const stop =
    bar.querySelector<HTMLElement>("[role='menuitem'][tabindex='0']") ??
    bar.querySelector<HTMLElement>("[role='menuitem']");
  stop?.focus();
}

function Menus() {
  const commands = useCommands();
  const enabled = useEnabled();
  return (
    <Menubar.Root className="menubar no-drag" onFocus={passFocus}>
      {menus.map((menu) => (
        <Menubar.Menu key={menu.label}>
          <Menubar.Trigger className="menu-trigger">{menu.label}</Menubar.Trigger>
          <Menubar.Portal>
            <Menubar.Content className="menu" align="start" sideOffset={2} loop>
              {menu.items.map((entry, index) => {
                if (entry === "-")
                  return <Menubar.Separator key={index} className="menu-separator" />;
                const command = commands.find((c) => c.id === entry.command);
                if (!command) throw new Error("Menu names an unknown command " + entry.command);
                return (
                  <MenuEntry
                    key={command.id}
                    command={command}
                    reason={
                      enabled(command.id)
                        ? null
                        : (command.reason ?? command.title + " is not available now.")
                    }
                  />
                );
              })}
            </Menubar.Content>
          </Menubar.Portal>
        </Menubar.Menu>
      ))}
    </Menubar.Root>
  );
}

export function TitleBar() {
  const store = useAppStore();
  const name = useApp((s) => s.project?.blueprint.name);
  const layout = useApp((s) => s.layout);
  const owner = useOwner();
  // docs/remote.md section 5: "<project> / <host label>". This computer's own host keeps "LEMON"
  // (docs/ui.md), so a window without remote hosts reads as before.
  const text = name ? `${name} / ${owner && !owner.local ? owner.label : "LEMON"}` : "LEMON";
  const act = (action: "minimize" | "maximize" | "close") =>
    store.getState().env.windowAction(action);
  return (
    <header className="titlebar">
      <LemonMark />
      <Menus />
      <div className="no-drag button-group">
        <CommandButton id="edit.undo" icon={<Undo2 size={15} aria-hidden />} />
        <CommandButton id="edit.redo" icon={<Redo2 size={15} aria-hidden />} />
      </div>
      <div className="spacer" />
      <button
        type="button"
        className="command-field no-drag"
        aria-label={`${text}, Command Field`}
        title="Command Field (Ctrl+K)"
        onClick={() => store.getState().openDialog({ kind: "command", scope: "all" })}
      >
        <Search size={13} aria-hidden />
        <span className="clip">{text}</span>
      </button>
      <div className="spacer" />
      <div className="no-drag button-group">
        <CommandButton
          id="view.left"
          icon={<PanelLeft size={15} aria-hidden />}
          pressed={layout.left}
        />
        <CommandButton
          id="view.bottom"
          icon={<PanelBottom size={15} aria-hidden />}
          pressed={layout.bottom}
        />
        <CommandButton
          id="view.right"
          icon={<PanelRight size={15} aria-hidden />}
          pressed={layout.right}
        />
      </div>
      <div className="no-drag button-group window-controls">
        <button
          type="button"
          className="icon-button"
          aria-label="Minimize"
          title="Minimize"
          onClick={() => act("minimize")}
        >
          <Minus size={15} aria-hidden />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Maximize"
          title="Maximize"
          onClick={() => act("maximize")}
        >
          <Square size={12} aria-hidden />
        </button>
        <button
          type="button"
          className="icon-button close"
          aria-label="Close"
          title="Close"
          onClick={() => act("close")}
        >
          <X size={15} aria-hidden />
        </button>
      </div>
    </header>
  );
}
