// What both modes show before the first conversation (docs/desktop.md 11.9). Nothing starts here: a
// conversation calls LEMON, and an agent that is not connected cannot.
import { useMemo } from "react";
import { HowToCall } from "../../base/HowToCall.tsx";
import { openSettings } from "../../settings/page.ts";
import { useShell } from "../../state/shell.ts";
import { rowsOf } from "./rows.ts";

export function Calling() {
  const agents = useShell((shell) => shell.agents);
  const rows = useMemo(() => rowsOf(agents), [agents]);
  return <HowToCall rows={rows} onConnect={() => openSettings("agents")} />;
}
