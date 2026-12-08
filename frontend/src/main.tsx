import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { ToastProvider } from "./components/Toast";
import { ConfirmProvider } from "./components/Confirm";
import { markPainted } from "./lib/splash";
import { initTheme } from "./lib/theme";

// Before the first render: the inline script in the page shell has already
// painted the right theme; this takes over (and follows the OS in Automatic).
initTheme();

const el = document.getElementById("scp-root");
if (el) {
  createRoot(el).render(
    <StrictMode>
      <ToastProvider>
        <ConfirmProvider>
          <App />
        </ConfirmProvider>
      </ToastProvider>
    </StrictMode>,
  );
  // Two frames, not one: the first is scheduled before React has committed, so
  // a cover lifted on it uncovers the blank frame it exists to hide.
  requestAnimationFrame(() => requestAnimationFrame(markPainted));
}
