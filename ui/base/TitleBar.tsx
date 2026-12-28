// The title bar of the approved screens. What stands in it depends on the mode, the corner with the
// mode switch is the same in both, so the switch never moves.
import type { ReactNode } from "react";
import type { Mode } from "../../shared/bridge.ts";
import { act } from "../bridge.ts";
import { t } from "../l10n/index.ts";
import {
  runCommand,
  shownKeys,
  spokenKeys,
  useCommand,
  useOffered,
  type CommandId,
} from "../state/keys.ts";
import { useCopies } from "../state/copies.ts";
import { useFirstSize, usePanel, type PanelName } from "../state/panels.ts";
import { useShell } from "../state/shell.ts";
import { useView } from "../state/view.ts";
import { BranchMenu } from "./BranchMenu.tsx";
import { IconButton } from "./Button.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { Logo, ProductName, Word } from "./Logo.tsx";
import { Rule } from "./Pane.tsx";
import { ProjectMenu } from "./ProjectMenu.tsx";
import { Segmented } from "./Switches.tsx";
import { tip } from "./Tooltip.tsx";
import "./TitleBar.css";

const Bar = ({ children, kind }: { children: ReactNode; kind: Mode | "setup" }) => (
  <header
    className={`ui-title ui-title-${kind}`}
    data-region=""
    tabIndex={-1}
    aria-label={t("app.title")}
  >
    {children}
  </header>
);

const WindowButton = ({
  icon,
  label,
  size,
  onClick,
}: {
  icon: IconName;
  label: string;
  size: number;
  onClick: () => void;
}) => (
  <button type="button" aria-label={label} onClick={onClick}>
    <Icon name={icon} size={size} weight={1.5} />
  </button>
);

/** The first setup has a size of its own, so it has no button for it. */
function WindowButtons({ fixed = false }: { fixed?: boolean }) {
  const maximized = useShell((shell) => shell.maximized);
  return (
    <div className="ui-window-buttons">
      <WindowButton
        icon="min"
        size={13}
        label={t("app.window.minimize")}
        onClick={() => void act({ do: "minimize" })}
      />
      {!fixed && (
        <WindowButton
          icon={maximized ? "copy" : "max"}
          size={11}
          label={t(maximized ? "app.window.restore" : "app.window.maximize")}
          onClick={() => void act({ do: "maximize" })}
        />
      )}
      <WindowButton
        icon="x"
        size={14}
        label={t("app.window.close")}
        onClick={() => void act({ do: "close" })}
      />
    </div>
  );
}

function ModeSwitch() {
  const mode = useView((view) => view.mode);
  const setMode = useView((view) => view.setMode);
  const keys = useOffered("mode")?.keys;
  return (
    <Segmented
      keys={keys}
      label={t("app.mode")}
      value={mode}
      cells={44}
      choices={[
        { id: "lite", text: <Word mode="lite" /> },
        { id: "pro", text: <Word mode="pro" /> },
      ]}
      onChoose={setMode}
    />
  );
}

function SettingsButton() {
  const over = useView((view) => view.over);
  const setOver = useView((view) => view.setOver);
  return (
    <IconButton
      icon="gear"
      size={15}
      label={t("app.settings")}
      keys="Ctrl ,"
      on={over === "settings"}
      onClick={() => setOver(over === "settings" ? null : "settings")}
    />
  );
}

/** Opens and closes a panel, with its keys. */
function PanelSwitch({ name, icon, keys }: { name: PanelName; icon: IconName; keys: string }) {
  const label = t(`app.panel.${name}`);
  const first = useFirstSize(name);
  const on = usePanel(name) !== false;
  const toggle = () => useView.getState().togglePanel(name, first);
  const id: CommandId = `panel.${name}`;
  useCommand(id, { keys, on, run: toggle });
  return <IconButton icon={icon} size={15} label={label} keys={keys} on={on} onClick={toggle} />;
}

const FIND_KEYS = "Ctrl K";

/** The finder belongs to Pro: the bar only opens it. */
function Find() {
  const offer = useOffered("find");
  const off = !offer || offer.off;
  const open = () => void runCommand("find");
  return (
    <>
      <button
        type="button"
        className="ui-find"
        aria-keyshortcuts={spokenKeys(FIND_KEYS)}
        disabled={off}
        onClick={open}
      >
        <Icon name="search" size={13} />
        <span className="ui-cut">{t("app.find")}</span>
        <kbd aria-hidden="true">{shownKeys(FIND_KEYS)}</kbd>
      </button>
      <button
        type="button"
        className="ui-icon-button ui-find-small"
        {...tip(t("app.find"), FIND_KEYS)}
        aria-label={t("app.find")}
        aria-keyshortcuts={spokenKeys(FIND_KEYS)}
        disabled={off}
        onClick={open}
      >
        <Icon name="search" size={15} />
      </button>
    </>
  );
}

function Branch() {
  const { copies, open } = useCopies();
  return <BranchMenu copies={copies} onCopy={({ id }) => open(id)} />;
}

export interface TitleBarProps {
  /** The first setup: the name of the product and of the chosen mode, nothing to choose. */
  setup?: boolean;
  /** Below stands no project, only that the versions do not fit: nothing to find, no panel (14.3). */
  bare?: boolean;
}

export function TitleBar({ setup = false, bare = false }: TitleBarProps) {
  const mode = useView((view) => view.mode);
  if (setup)
    return (
      <Bar kind="setup">
        <div className="ui-title-start">
          <Logo />
          <ProductName />
          <Word mode={mode} />
        </div>
        <WindowButtons fixed />
      </Bar>
    );
  const pro = mode === "pro";
  return (
    <Bar kind={mode}>
      <div className="ui-title-start">
        <Logo />
        <ProjectMenu />
        {pro && <Branch />}
      </div>
      <div className="ui-title-end">
        {pro && !bare && (
          <>
            <Find />
            <span className="ui-title-panels">
              <PanelSwitch name="files" icon="pleft" keys="Ctrl B" />
              <PanelSwitch name="timeline" icon="pbottom" keys="Ctrl J" />
              <PanelSwitch name="side" icon="pright" keys="Ctrl Alt B" />
            </span>
            <Rule />
          </>
        )}
        <ModeSwitch />
        <SettingsButton />
      </div>
      <WindowButtons />
    </Bar>
  );
}
