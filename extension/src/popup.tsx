import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ExtensionShell } from "./shell";
import "./popup.css";

// Popup 與 side panel / 完整分頁載入同一套完整 App，
// 只以 .moonshot-popup compact 樣式縮小字體、標籤與間距。
const rootEl = document.querySelector<HTMLElement>("[data-popup-root]");
if (!rootEl) throw new Error("missing popup root element");

createRoot(rootEl).render(
  <StrictMode>
    <ExtensionShell popup />
  </StrictMode>,
);
