import { t } from "../l10n/index.ts";
import { IconButton } from "./Button.tsx";
import { useCopy } from "./copy.ts";
import "./Command.css";

/** A button that copies, and shows for a moment that it did. */
export function CopyButton({
  text,
  name,
  className,
}: {
  text: string;
  /** Its name where several stand on one screen. */
  name?: string;
  className?: string;
}) {
  const { state, copy } = useCopy();
  const icon = { idle: "copy", copied: "check", failed: "warn" } as const;
  const label = {
    idle: "parts.copy",
    copied: "parts.copied",
    failed: "parts.copyFailed",
  } as const;
  return (
    <IconButton
      className={className}
      icon={icon[state]}
      label={t(label[state])}
      name={state === "idle" ? name : undefined}
      onClick={() => void copy(text)}
    />
  );
}

/**
 * A command as the agent wants to run it, whole and with every line break. The button that copies it
 * comes with the pointer or the focus. `sign` is what stands before it: `$`, or nothing.
 */
export const Command = ({ text, sign = "$" }: { text: string; sign?: string }) => (
  <div className="ui-command">
    {sign && <s aria-hidden="true">{sign}</s>}
    <code>{text}</code>
    <CopyButton text={text} />
  </div>
);
