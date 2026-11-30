#!/usr/bin/env node
// Kaona Kit 1.3.0 in Kaona Wheel: headless Chrome check of the built app (dist/),
// modelled on kaona-os docs/kaona-studio/kit/verifier-motion.mjs (HANDOFFS/27 §5).
//
//   npm run build && node scripts/verify-kit-motion.mjs [--chrome=path] [--cdp=9614] [--http=5614]
//
// - Serves dist/ on 127.0.0.1 (its index.html carries the production CSP meta).
// - Starts its own Chrome (--headless=new --mute-audio, own temporary profile, removed at the end).
// - For each gesture (a real CDP mouse click, key or typing):
//     normal mode: an animation does start (else the test proves nothing), and 2 s after the
//     gesture document.getAnimations() is empty and no requestAnimationFrame ran in the
//     following second;
//     guardrail modes (reduced motion emulated, html.kaona-calm, html.kaona-lite,
//     html[data-perf="low"]): no movement at the gesture, final state at once.
// - Everywhere: no console error and no CSP violation.
// - The wheel (?window=overlay): opening and choosing a sector never wait for an animation.
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const A = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  if (m) A[m[1]] = m[2] == null ? "1" : m[2];
}
const PORT_CDP = +(A.cdp || 9614);
const PORT_HTTP = +(A.http || 5614);
const MODES = (A.modes || "normal,reduced,calm,lite,perf").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAPTURES = A.captures ? path.resolve(A.captures) : null;
async function capture(name) {
  if (!CAPTURES) return;
  fs.mkdirSync(CAPTURES, { recursive: true });
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(CAPTURES, name.replace(/[^a-z0-9]+/gi, "-").toLowerCase() + ".png"), Buffer.from(r.data, "base64"));
}

function findChrome() {
  if (A.chrome) return A.chrome;
  const c = [
    path.join(process.env.ProgramFiles || "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Microsoft/Edge/Application/msedge.exe"),
  ];
  const f = c.find((x) => x && fs.existsSync(x));
  if (!f) throw new Error("Chrome introuvable : --chrome=chemin");
  return f;
}
const portFree = (port) =>
  new Promise((res) => {
    const s = net.createServer();
    s.once("error", () => res(false));
    s.once("listening", () => s.close(() => res(true)));
    s.listen(port, "127.0.0.1");
  });

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json", ".ico": "image/x-icon", ".wav": "audio/wav" };
function server() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    let p = path.normalize(path.join(dist, decodeURIComponent(u.pathname)));
    if (!p.startsWith(dist)) return res.writeHead(403).end();
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
    if (!fs.existsSync(p)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
    fs.createReadStream(p).pipe(res);
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.wait = new Map();
    this.handlers = [];
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.wait.has(m.id)) {
        const { res, rej } = this.wait.get(m.id);
        this.wait.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      } else if (m.method) this.handlers.forEach((h) => h(m));
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.wait.delete(id);
        rej(new Error(`CDP ${method} : pas de réponse en 15 s`));
      }, 15000);
      this.wait.set(id, {
        res: (v) => (clearTimeout(timer), res(v)),
        rej: (e) => (clearTimeout(timer), rej(e)),
      });
    });
  }
  on(h) {
    this.handlers.push(h);
  }
}

let cdp;
const problems = [];
const consoleLog = [];
async function ev(expr) {
  const r = await cdp.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expr.slice(0, 80)} : ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function center(sel) {
  const c = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!c) throw new Error(`introuvable : ${sel}`);
  return c;
}
async function mouse(type, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
async function click(sel) {
  const { x, y } = await center(sel);
  await mouse("mouseMoved", x, y);
  await mouse("mousePressed", x, y);
  await mouse("mouseReleased", x, y);
}
async function typeText(t) {
  // One key at a time, like a person typing (Input.insertText can stall on a React-controlled input).
  for (const ch of t) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
    await sleep(40);
  }
}
const RAF = `(() => { if (window.__krafWrapped) return; window.__krafWrapped = true; const o = window.requestAnimationFrame.bind(window); window.__kraf = 0; window.requestAnimationFrame = (cb) => { window.__kraf++; return o(cb); }; })();`;
const runningAnims = () => ev("document.getAnimations().filter((a) => a.playState === 'running').length");
// An opacity-only fade of 200 ms or less is allowed under the guardrails.
const movingAnims = () =>
  ev(`document.getAnimations().filter((a) => { if (a.playState !== 'running') return false; const k = a.effect && a.effect.getKeyframes ? a.effect.getKeyframes() : []; const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : {}; const onlyOpacity = k.length && k.every((f) => Object.keys(f).every((p) => ['opacity', 'offset', 'easing', 'composite', 'computedOffset'].includes(p))); return !(onlyOpacity && (+t.duration || 0) <= 200); }).length`);

async function load(url, mode) {
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: mode === "reduced" ? "reduce" : "no-preference" }] });
  await cdp.send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    const ok = await ev("document.readyState === 'complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length > 0").catch(() => false);
    if (ok) break;
  }
  await ev(RAF);
  await ev(`(() => { const h = document.documentElement; h.classList.toggle('kaona-calm', ${mode === "calm"}); h.classList.toggle('kaona-lite', ${mode === "lite"}); if (${mode === "perf"}) h.dataset.perf = 'low'; else delete h.dataset.perf; })()`);
  await sleep(1500);
}

// Each gesture: { name, url, prepare?(), act(), expectFinal?() -> string|null, longLived? }
// filled in after the UI wiring (see GESTURES below).
import { GESTURES } from "./verify-kit-gestures.mjs";

async function runGesture(g, mode, base) {
  const h = { ev, click, typeText, sleep };
  await load(base + (g.url || ""), mode);
  if (g.prepare) await g.prepare(h);
  await sleep(300);
  await ev("window.__kraf = 0");
  await g.act(h);
  await sleep(60);
  const atGesture = mode === "normal" ? await runningAnims() : await movingAnims();
  // The kit's own element must move (not only the app's colour transitions).
  const kitAnims = g.kitTarget ? await ev(`document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.matches && a.effect.target.matches(${JSON.stringify(g.kitTarget)})).length`) : null;
  const finalErr = g.expectFinal ? await g.expectFinal(h, mode) : null;
  if (mode === "normal") {
    if (!g.noAnimExpected && atGesture === 0) problems.push(`[${mode}] ${g.name} : aucune animation au geste (le test ne prouve rien)`);
    if (g.kitTarget && kitAnims === 0) problems.push(`[${mode}] ${g.name} : la brique du kit ne bouge pas (${g.kitTarget})`);
  } else if (atGesture > 0) {
    const which = await ev(`[...new Set(document.getAnimations().filter((a) => a.playState === 'running').map((a) => { const t = a.effect && a.effect.target; const c = t ? (typeof t.className === 'string' ? t.className : (t.className && t.className.baseVal) || t.tagName) : '?'; return (a.animationName || a.transitionProperty || 'waapi') + ' @ ' + String(c).split(' ').slice(0, 3).join(' '); }))].slice(0, 6).join(' | ')`);
    problems.push(`[${mode}] ${g.name} : ${atGesture} animation(s) de mouvement malgré le garde-fou (${which})`);
  }
  if (finalErr) problems.push(`[${mode}] ${g.name} : état final immédiat faux (${finalErr})`);
  if (mode === "normal") await capture(`${g.name} 1 geste`);
  if (g.waitDone) await g.waitDone(h);
  const doneErr = g.afterDone ? await g.afterDone(h, mode) : null;
  if (doneErr) problems.push(`[${mode}] ${g.name} : ${doneErr}`);
  await sleep(2000);
  if (mode === "normal") await capture(`${g.name} 2 fin`);
  const after = await runningAnims();
  if (after > 0) problems.push(`[${mode}] ${g.name} : ${after} animation(s) encore en cours 2 s après le geste`);
  await ev("window.__kraf = 0");
  await sleep(1000);
  const raf = await ev("window.__kraf");
  if (raf > 0) problems.push(`[${mode}] ${g.name} : ${raf} requestAnimationFrame dans la seconde qui suit`);
  console.log(`  ${mode.padEnd(7)} ${g.name.padEnd(40)} au geste ${atGesture}${kitAnims != null ? ` (kit ${kitAnims})` : ""}, après 2 s ${after}, rAF ${raf}${finalErr ? " ÉTAT FAUX" : ""}`);
}

async function main() {
  if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("dist/ manquant : npm run build");
  if (!(await portFree(PORT_CDP)) || !(await portFree(PORT_HTTP))) throw new Error(`Ports ${PORT_CDP}/${PORT_HTTP} occupés`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kw-kit-chrome-"));
  const srv = server();
  await new Promise((r) => srv.listen(PORT_HTTP, "127.0.0.1", r));
  const chrome = spawn(findChrome(), ["--headless=new", `--remote-debugging-port=${PORT_CDP}`, `--user-data-dir=${profile}`, "--mute-audio", "--no-first-run", "--no-default-browser-check", "--window-size=1440,960", "about:blank"], { stdio: "ignore" });
  try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(150);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/list`)).json();
        target = list.find((t) => t.type === "page");
      } catch {}
    }
    if (!target) throw new Error("Chrome ne répond pas");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      ws.addEventListener("open", r);
      ws.addEventListener("error", j);
    });
    cdp = new Cdp(ws);
    cdp.on((m) => {
      if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "warning")) {
        consoleLog.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
      }
      if (m.method === "Page.javascriptDialogOpening") {
        consoleLog.push(`dialogue ${m.params.type} : ${m.params.message}`);
        cdp.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
      }
      if (m.method === "Runtime.exceptionThrown") consoleLog.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
      if (m.method === "Log.entryAdded" && (m.params.entry.level === "error" || /Content Security Policy/i.test(m.params.entry.text))) consoleLog.push(`log: ${m.params.entry.text}`);
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    const base = `http://127.0.0.1:${PORT_HTTP}/index.html`;
    const version = await (async () => {
      await load(base, "normal");
      return ev("window.KaonaMotion && window.KaonaMotion.version");
    })();
    if (version !== "1.3.0") problems.push(`KaonaMotion.version = ${version} (1.3.0 attendu)`);
    console.log(`KaonaMotion ${version} chargé ; ${GESTURES.length} gestes × ${MODES.length} modes`);
    const only = A.only ? A.only.split(",") : null;
    const chosen = only ? GESTURES.filter((g) => only.some((o) => g.name.includes(o))) : GESTURES;
    for (const mode of MODES) for (const g of chosen) {
      try {
        await runGesture(g, mode, base);
      } catch (e) {
        problems.push(`[${mode}] ${g.name} : ${e.message}`);
      }
    }
  } finally {
    try {
      chrome.kill();
    } catch {}
    srv.close();
    await sleep(500);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
  }
  for (const c of consoleLog) problems.push(`console ${c}`);
  if (problems.length) {
    console.log(`\n✗ ${problems.length} problème(s) :`);
    for (const p of problems) console.log("  - " + p);
    process.exit(1);
  }
  console.log("\n✓ Kit 1.3.0 : 0 erreur console / CSP, 0 animation et 0 rAF 2 s après chaque geste, garde-fous respectés");
}

main().catch((e) => {
  console.error("✗", e);
  process.exit(1);
});
