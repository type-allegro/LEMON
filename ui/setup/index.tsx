// The first setup (docs/desktop.md chapter 13): how much the person wants to see, then which agents
// LEMON connects. The window has the look of the chosen mode at once. The heading, the cards and the
// buttons keep their place in both, so a second press undoes the first.
import { useState } from "react";
import { Agents } from "./Agents.tsx";
import { Mode } from "./Mode.tsx";
import { Way, type Step } from "./Way.tsx";
import "./setup.css";

export default function Setup() {
  const [{ step, arrived }, go] = useState<{ step: Step; arrived: boolean }>({
    step: "mode",
    arrived: false,
  });
  return (
    <div className="setup">
      <Way now={step} />
      {step === "mode" ? (
        <Mode arrived={arrived} onNext={() => go({ step: "agents", arrived: true })} />
      ) : (
        <Agents onBack={() => go({ step: "mode", arrived: true })} />
      )}
    </div>
  );
}
