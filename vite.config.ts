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

const cspPlugin = (): Plugin => ({
  name: "kaona-production-csp",
  apply: "build",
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
