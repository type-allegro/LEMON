import type { ComponentProps, ReactNode } from "react";
import type { Actor } from "../../src/shared/journal";
import type { Provenance } from "../../src/shared/session";
import { ActorMark } from "../Common";
import { keyLabel, t } from "../l10n";

export function Icon({ name }: { name: string }) {
  return <span className={`codicon codicon-${name}`} aria-hidden="true" />;
}

export function ToolMark({ tool }: { tool: string }) {
  const actor: Actor =
    tool === "claude-code" ||
    tool === "codex" ||
    tool === "cursor" ||
    tool === "git" ||
    tool === "person"
      ? tool
      : "other";
  return <ActorMark actor={actor} />;
}

export function ProvenanceBadge({ source }: { source: Provenance }) {
  return <span className={`session-provenance session-${source}`}>{t(`session.${source}`)}</span>;
}

export function Key({ command }: { command: string }) {
  const label = keyLabel(command);
  return label ? <kbd>{label}</kbd> : null;
}

export function Control({
  icon,
  shortcut,
  children,
  ...props
}: ComponentProps<"button"> & {
  icon?: string;
  shortcut?: string;
  children?: ReactNode;
}) {
  return (
    <button type="button" {...props}>
      {icon && <Icon name={icon} />}
      {children}
      {shortcut && <Key command={shortcut} />}
    </button>
  );
}

export function IconButton({
  icon,
  label,
  ...props
}: ComponentProps<"button"> & { icon: string; label: string }) {
  return (
    <Control
      {...props}
      icon={icon}
      title={label}
      aria-label={label}
      className={`session-icon ${props.className ?? ""}`}
    />
  );
}
