import { useEffect, useState, type ReactNode } from "react";
import type { Loaded } from "../state/loaded.ts";
import { whyNot } from "../state/problem.ts";
import { t } from "../l10n/index.ts";
import { Button } from "./Button.tsx";
import { useTold } from "./Notice.tsx";
import { None } from "./Pane.tsx";

/** An answer that comes at once must not flash a word before it. */
const SAY_AFTER_MS = 300;

function Loading() {
  const [say, setSay] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSay(true), SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status">
      {say && (
        <None>
          <i className="ui-turning" />
          {t("parts.loading")}
        </None>
      )}
    </div>
  );
}

/** Nobody pressed for the first answer, so it is told politely. A try that fails again is an alert. */
function Failed({ of }: { of: Loaded<unknown> & { again: () => void } }) {
  const [pressed, setPressed] = useState(false);
  const why = of.problem ? whyNot(of.problem) : "";
  useTold(why, why);
  return (
    <div role={pressed && !of.asking ? "alert" : undefined}>
      <None>
        <span>{why}</span>
        <Button
          size="small"
          busy={of.asking}
          onClick={() => {
            setPressed(true);
            of.again();
          }}
        >
          {t("parts.again")}
        </Button>
      </None>
    </div>
  );
}

/** Shows a view's own data (`useLoaded`), or that it is on its way, that there is none, or why not. */
export function ShowLoaded<T>({
  of,
  empty,
  children,
}: {
  of: Loaded<T> & { again: () => void };
  /** What stands there when there is an answer with nothing in it. */
  empty: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (of.data !== null && of.state === "ready") return children(of.data);
  if (of.state === "empty") return <None>{empty}</None>;
  if (of.state !== "failed") return <Loading />;
  return <Failed of={of} />;
}
