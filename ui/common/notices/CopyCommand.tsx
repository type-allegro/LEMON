import { Button, Icon, useCopy } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import "./CopyCommand.css";

const ICON = { idle: "copy", copied: "check", failed: "warn" } as const;

/**
 * A short command that is copied by pressing it. The pointer does not take the focus from where the
 * person was, such as a half-written answer; with the keyboard it stays on the button.
 */
export function CopyCommand({ text }: { text: string }) {
  const { state, copy } = useCopy();
  return (
    <Button
      className="copy-command"
      aria-label={t("notice.copy", { command: text })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void copy(text)}
    >
      <code>{text}</code>
      <Icon name={ICON[state]} size={13} />
    </Button>
  );
}
