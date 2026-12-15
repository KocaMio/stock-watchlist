import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ExtensionShell } from "./shell";

const rootEl = document.querySelector<HTMLElement>("[data-extension-root]");
if (!rootEl) throw new Error("missing extension root element");

createRoot(rootEl).render(
  <StrictMode>
    <ExtensionShell />
  </StrictMode>,
);
