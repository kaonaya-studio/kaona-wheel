import React from "react";
import ReactDOM from "react-dom/client";
import "../vendor/kaona-kit/1.3.0/kaona-sons.js";
import "../vendor/kaona-kit/1.3.0/kaona-motion.js";
import "../vendor/kaona-kit/1.3.0/kaona-sons-reglages.js";
import "../vendor/kaona-kit/1.3.0/kaona-motion.css";
import App from "./App";
import "./index.css";
import "./aura-g.js";
import "./seg-overflow.js";
import { wheelBridge } from "./bridge/wheelBridge";
import { installSmartScrollbars } from "./core/smartScrollbars";

document.documentElement.dataset.platform = wheelBridge.platform;
installSmartScrollbars();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
