// The window of the product with small screens below its bar, for what a real screen will rely on:
// the text that is typed survives a change of the mode, the commands it offers work from the bar,
// and the settings stand over it.
import { useState } from "react";
import { App } from "../../../ui/App.tsx";
import { Button, Checkbox, GrowField, Region } from "../../../ui/base/index.ts";
import { openRequests, useData, useProject } from "../../../ui/state/data.ts";
import { useDecision } from "../../../ui/state/decide.ts";
import { useCommand } from "../../../ui/state/keys.ts";
import { useHostReady } from "../../../ui/state/shell.ts";
import { useTyped } from "../../../ui/state/view.ts";

function Screen({ name }: { name: string }) {
  const project = useProject();
  const waiting = useData((data) => openRequests(data).length);
  const ready = useHostReady();
  const [text, type] = useTyped("answer");
  const [ran, setRan] = useState("");
  const sent = useDecision("sample");
  useCommand("find", { keys: "Ctrl K", run: () => setRan("find") });
  useCommand("newTask", { keys: "Ctrl N", run: () => setRan("newTask") });
  useCommand("allow", { keys: "Alt A", off: !ready, run: () => setRan("allow") });
  return (
    <>
      <Region label="Answer">
        <GrowField label="Answer" value={text} onType={type} onSend={() => {}} />
        <output>{`${name} ${waiting} ${ran}`}</output>
      </Region>
      <Region label="Decision">
        <Button
          off={sent.off}
          busy={sent.busy}
          onClick={() => void sent.send("call.forget", { project: project?.id ?? "" })}
        >
          Decide
        </Button>
        <p>{sent.refused}</p>
      </Region>
    </>
  );
}

const SCREENS = {
  lite: () => <Screen name="lite" />,
  pro: () => <Screen name="pro" />,
  setup: () => <Screen name="setup" />,
  settings: () => (
    <Checkbox on={false} onChange={() => {}}>
      A setting
    </Checkbox>
  ),
};

export const Window = () => <App screens={SCREENS} />;
