import React from "react";
import ReactDOM from "react-dom/client";
import "../vendor/kaona-kit/1.3.0/kaona-sons.js";
import "../vendor/kaona-kit/1.3.0/kaona-motion.js";
import "../vendor/kaona-kit/1.3.0/kaona-sons-reglages.js";
import "../vendor/kaona-kit/1.3.0/kaona-motion.css";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
