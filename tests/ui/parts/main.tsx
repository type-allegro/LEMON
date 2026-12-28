// The page with every part in every state. It is not part of the product. `#<scene>` shows one alone,
// at the place and the width a draft has it, `#window` the whole window with small screens below
// its bar, `#*` or nothing all of the parts.
import { createRoot } from "react-dom/client";
import "../../../ui/base/theme.css";
import "../../../ui/base/base.css";
import "../../../ui/base/fonts.css";
import { announce, Announcer } from "../../../ui/base/Announcer.tsx";
import { loadFonts } from "../../../ui/base/fonts.ts";
import { Tooltips } from "../../../ui/base/Tooltip.tsx";
import { onEvent } from "../../../ui/bridge.ts";
import { useLanguage } from "../../../ui/l10n/react.ts";
import { startData, useData } from "../../../ui/state/data.ts";
import { listen } from "../../../ui/state/events.ts";
import { startKeys } from "../../../ui/state/keys.ts";
import { startLook } from "../../../ui/state/look.ts";
import { SCENES } from "./scenes.tsx";
import { Window } from "./window.tsx";
import "./parts.css";

function Page({ name }: { name: string }) {
  useLanguage();
  const known = useData((data) => data.state !== "loading");
  if (!known) return null;
  const only = SCENES[name];
  if (only)
    return (
      <div className="alone" data-scene={name} style={{ width: only.width }}>
        <only.Draw />
      </div>
    );
  return (
    <main className="all">
      {Object.entries(SCENES).map(([id, { width, Draw }]) => (
        <section key={id} data-scene={id} style={{ width }} aria-label={id}>
          <Draw />
        </section>
      ))}
    </main>
  );
}

startLook();
startData();
startKeys();
listen();
const settled = new Promise<void>((resolve) => {
  onEvent((event) => event.type === "agents" && resolve());
});
await Promise.all([loadFonts(), settled]);
const name = decodeURIComponent(location.hash.slice(1));
createRoot(document.getElementById("root") as HTMLElement).render(
  name === "window" ? (
    <Window />
  ) : (
    <>
      <Page name={name} />
      <Announcer />
      <Tooltips />
    </>
  ),
);
Object.assign(window, { announce });
