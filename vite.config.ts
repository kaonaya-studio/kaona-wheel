import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Content-Security-Policy of the packaged app. Build only: the dev server needs
// inline scripts and a websocket for hot reload.
//  - scripts and styles come from the app's own files; 'unsafe-eval' is only
//    there for the calculator tool (new Function on a digits-and-operators string)
//  - images: app files, data: URLs (icons, covers, thumbnails) and canvas blobs
//  - connect-src 'none': the windows never talk to the network, the main process does
const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// KAONA_WEB_EMBED=1: web build embedded in Kaona Studio (kaona-os /apps/kaona-wheel/).
// That page runs kaona-web-shim.js (fetch, WebSocket) under the CSP of
// kaona-os itself, so the Electron CSP above is left out of that build only.
const isWebEmbed = process.env.KAONA_WEB_EMBED === "1";

const cspPlugin = (): Plugin => ({
  name: "kaona-production-csp",
  apply: (_config, env) => env.command === "build" && !isWebEmbed,
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: { "http-equiv": "Content-Security-Policy", content: PRODUCTION_CSP },
      injectTo: "head-prepend",
    },
  ],
});

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss(), cspPlugin()],
  server: {
    host: "127.0.0.1",
    port: 5189,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
  },
});
