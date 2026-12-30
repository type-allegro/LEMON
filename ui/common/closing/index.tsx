// The person closes the window while work started in the app runs, or while files have text that is
// not saved (docs/desktop.md section 10.3). `closing` of `useShell` says how many of each; null, and
// nothing is asked. Escape and `Keep editing` stay in the window and tell the main process, so that
// the next close asks again.
import { useState } from "react";
import { act } from "../../bridge.ts";
import { Button, Dialog } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useShell } from "../../state/shell.ts";

const stay = () => {
  useShell.setState({ closing: null });
  void act({ do: "stay" });
};

function Question({ running, unsaved }: { running: number; unsaved: number }) {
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
  const isWork = running > 0;
  /** Then Enter keeps the window, and leaving the text takes a button of its own. */
  const isText = unsaved > 0;
  return (
    <Dialog
      open
      question
      start="[data-start]"
      // Wide enough for three buttons in one row.
      width={isWork && isText ? 500 : undefined}
      onClose={stay}
      title={
        isWork
          ? t("closing.title", { count: running })
          : t("closing.unsaved.title", { count: unsaved })
      }
      footer={
        <>
          {isWork && (
            <Button
              busy={pressed === "stop"}
              off={pressed === "close"}
              onClick={() => void leave("stop")}
            >
              {t("closing.stop", { count: running })}
            </Button>
          )}
          <Button
            kind={isText ? "plain" : "main"}
            data-start={isText ? undefined : ""}
            busy={pressed === "close"}
            off={pressed === "stop"}
            onClick={() => void leave("close")}
          >
            {t(isText ? "closing.unsaved.close" : "app.window.close")}
          </Button>
          {isText && (
            <Button kind="main" data-start="" off={pressed !== null} onClick={stay}>
              {t("time.edit.keep")}
            </Button>
          )}
        </>
      }
    >
      {isWork && <p>{t("closing.note", { count: running })}</p>}
      {isText && <p>{t("closing.unsaved.note")}</p>}
      {refused && <p role="alert">{refused}</p>}
    </Dialog>
  );
}

export function Closing() {
  const asked = useShell((shell) => shell.closing);
  return asked === null ? null : <Question {...asked} />;
}
