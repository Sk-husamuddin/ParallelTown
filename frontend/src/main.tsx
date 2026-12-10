import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
// Bundle fonts offline so boot never depends on the network.
// Inter (variable, UI) + JetBrains Mono (mono readouts) via @fontsource.
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
