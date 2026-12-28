import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./base/theme.css";
import "./base/base.css";
import "./base/fonts.css";
import { App } from "./App.tsx";
import { announce } from "./base/Announcer.tsx";
import { loadFonts } from "./base/fonts.ts";
import { onEvent } from "./bridge.ts";
import { formatNumber, t } from "./l10n/index.ts";
import { startData } from "./state/data.ts";
import { listen } from "./state/events.ts";
import { startFocus } from "./state/focus.ts";
import { keepNow } from "./state/keep.ts";
import { startKeys } from "./state/keys.ts";
import { startLook } from "./state/look.ts";
import { startTelling } from "./state/tell.ts";

/** The language and the mode come with the first events. Longer than this the window does not wait. */
const FIRST_WORD_MS = 400;

const firstWord = new Promise<void>((resolve) => {
  setTimeout(resolve, FIRST_WORD_MS);
  const stop = onEvent((event) => {
    if (event.type !== "look") return;
    // The other first events come in the same turn.
    setTimeout(resolve);
    queueMicrotask(() => stop());
  });
});

startLook();
startData();
startTelling(announce);
startKeys((zoom) =>
  announce(t("app.size", { percent: formatNumber(zoom, { style: "percent" }) }), "size"),
);
startFocus();
listen();
window.addEventListener("pagehide", keepNow);

void Promise.all([loadFonts(), firstWord]).then(() =>
  createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
