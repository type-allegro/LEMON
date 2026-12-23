import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Bridge } from "./contract";
import { App, envFor } from "./app/App";
import "./theme.css";
import "./app/app.css";

declare global {
  interface Window {
    lemon?: Bridge;
  }
}

const root = document.getElementById("root")!;
const bridge = window.lemon;
createRoot(root).render(
  <StrictMode>
    {bridge ? (
      <App env={envFor(bridge)} />
    ) : (
      <main className="fatal" data-testid="connection">
        No host bridge in this window.
      </main>
    )}
  </StrictMode>,
);
