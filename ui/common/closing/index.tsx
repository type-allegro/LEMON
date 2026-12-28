// The person closes the window while work started in the app runs (docs/desktop.md section 10.3).
// `closing` of `useShell` says how many; null, and nothing is asked. Escape stays in the window and
// tells nobody.
import { useState } from "react";
import { act } from "../../bridge.ts";
import { Button, Dialog } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useShell } from "../../state/shell.ts";

const stay = () => useShell.setState({ closing: null });

function Question({ count }: { count: number }) {
  /** Which of the two was pressed: the window goes away in a moment. */
  const [pressed, setPressed] = useState<"close" | "stop" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const leave = async (how: "close" | "stop") => {
    setPressed(how);
    const reply = await act(how === "stop" ? { do: "close", stop: true } : { do: "close" });
    if (reply.ok) return;
    setPressed(null);
    setRefused(reply.error.message);
  };
  return (
    <Dialog
      open
      question
      start="[data-start]"
      onClose={stay}
      title={t("closing.title", { count })}
      footer={
        <>
          <Button
            busy={pressed === "stop"}
            off={pressed === "close"}
            onClick={() => void leave("stop")}
          >
            {t("closing.stop", { count })}
          </Button>
          <Button
            kind="main"
            data-start=""
            busy={pressed === "close"}
            off={pressed === "stop"}
            onClick={() => void leave("close")}
          >
            {t("app.window.close")}
          </Button>
        </>
      }
    >
      <p>{t("closing.note", { count })}</p>
      {refused && <p role="alert">{refused}</p>}
    </Dialog>
  );
}

export function Closing() {
  const count = useShell((shell) => shell.closing);
  return count === null ? null : <Question count={count} />;
}
