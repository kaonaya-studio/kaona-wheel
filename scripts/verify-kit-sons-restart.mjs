#!/usr/bin/env node
// Kaona Kit 1.3.0 in Kaona Wheel: the sound settings survive a restart, and the wheel window follows them.
//
//   npm run build && node scripts/verify-kit-sons-restart.mjs [--chrome=path] [--cdp=9615] [--http=5615]
//
// Headless Chrome (--mute-audio, its own temporary profile, removed at the end), the built app (dist/):
//  1. Settings > Appearance: turn "Hover" and "Clicks" off with real clicks, then the main switch off.
//  2. Chrome is closed and started again on the same profile (an app restart: same Local Storage).
//  3. The block shows the main switch off and its list hidden; turned back on, Hover and Clicks are still off,
//     the other four types on.
//  4. The wheel window (?window=overlay, another window of the same app) plays no hover and no click,
//     and still plays the other types (jouer() returns false / true: Chrome is muted anyway).
import { spawn } from "node:child_process";
import http from "node:http";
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
const PORT_CDP = +(A.cdp || 9615);
const PORT_HTTP = +(A.http || 5615);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];
const consoleLog = [];

function findChrome() {
  if (A.chrome) return A.chrome;
  const c = [
    path.join(process.env.ProgramFiles || "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Google/Chrome/Application/chrome.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Google/Chrome/Application/chrome.exe"),
  ];
  const f = c.find((x) => x && fs.existsSync(x));
  if (!f) throw new Error("Chrome introuvable : --chrome=chemin");
  return f;
}
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json", ".wav": "audio/wav" };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  let p = path.normalize(path.join(dist, decodeURIComponent(u.pathname)));
  if (!p.startsWith(dist)) return res.writeHead(403).end();
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, "index.html");
  if (!fs.existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});

let ws;
let seq = 0;
const waiting = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => {
    const timer = setTimeout(() => (waiting.delete(id), rej(new Error(`CDP ${method} : pas de réponse`))), 15000);
    waiting.set(id, (m) => (clearTimeout(timer), m.error ? rej(new Error(m.error.message)) : res(m.result)));
  });
}
async function ev(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expr.slice(0, 80)} : ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
  return r.result.value;
}
async function click(sel) {
  const c = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!c) throw new Error(`introuvable : ${sel}`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: c.x, y: c.y, button: "left", clickCount: 1 });
  await sleep(350);
}
async function load(url) {
  await send("Page.navigate", { url });
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    if (await ev("document.readyState === 'complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length > 0").catch(() => false)) break;
  }
  await sleep(1200);
}
async function openSoundSettings() {
  const ok = await ev(`(() => { const b = [...document.querySelectorAll('aside button')].find((x) => x.textContent.trim() === 'Settings'); if (!b) return false; b.setAttribute('data-kw-target', '1'); return true; })()`);
  if (!ok) throw new Error("bouton Settings introuvable");
  await click("[data-kw-target]");
  await click('[data-kpill-key="appearance"]');
  if (!(await ev("!!document.querySelector('.k-sounds .ksons')"))) throw new Error("bloc « Interface sounds » absent");
}
const row = (id) => `.k-sounds .ksons__ligne[data-groupe="${id}"] .ktoggle`;
const MAIN = ".k-sounds .ksons__ligne--general .ktoggle";
const checked = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).getAttribute('aria-checked') === 'true'`);

async function startChrome(profile) {
  const chrome = spawn(findChrome(), ["--headless=new", `--remote-debugging-port=${PORT_CDP}`, `--user-data-dir=${profile}`, "--mute-audio", "--no-first-run", "--no-default-browser-check", "--window-size=1440,960", "about:blank"], { stdio: "ignore" });
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(150);
    try {
      target = (await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/list`)).json()).find((t) => t.type === "page");
    } catch {}
  }
  if (!target) throw new Error("Chrome ne répond pas");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => (ws.addEventListener("open", r), ws.addEventListener("error", j)));
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") consoleLog.push(`exception: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    else if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "warning")) consoleLog.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    else if (m.method === "Log.entryAdded" && (m.params.entry.level === "error" || /Content Security Policy/i.test(m.params.entry.text))) consoleLog.push(`log: ${m.params.entry.text}`);
  });
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  return chrome;
}
async function stopChrome(chrome) {
  try {
    await send("Browser.close");
  } catch {}
  await new Promise((r) => {
    if (chrome.exitCode != null) return r();
    chrome.once("exit", r);
    setTimeout(() => (chrome.kill(), r()), 4000);
  });
  await sleep(500);
}
const expect = (ok, why) => {
  if (!ok) problems.push(why);
  console.log(`  ${ok ? "ok " : "NON"} ${why}`);
};

async function main() {
  if (!fs.existsSync(path.join(dist, "index.html"))) throw new Error("dist/ manquant : npm run build");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sons-chrome-"));
  await new Promise((r) => srv.listen(PORT_HTTP, "127.0.0.1", r));
  const base = `http://127.0.0.1:${PORT_HTTP}/index.html`;
  try {
    console.log("1. Premier lancement : couper Hover, Clicks, puis tout");
    let chrome = await startChrome(profile);
    await load(base);
    expect((await ev("window.KaonaSons && window.KaonaSons.version")) === "1.1.0", "KaonaSons 1.1.0 chargé");
    await openSoundSettings();
    expect((await ev("document.querySelectorAll('.k-sounds .ksons__ligne[data-groupe]').length")) === 6, "six types affichés (Hover compris : appli d'ordinateur)");
    expect(await ev(`document.querySelector('.k-sounds .ksons__ligne--general .ksons__titre').textContent === 'Interface sounds'`), "titre « Interface sounds »");
    await click(row("hover"));
    await click(row("click"));
    await click(MAIN);
    expect((await ev("localStorage.getItem('kaona:sons')")) === "off", "kaona:sons = off");
    expect((await ev("localStorage.getItem('kaona:sons:off')")) === '["hover","click"]', "kaona:sons:off = [hover, click]");
    await stopChrome(chrome);

    console.log("2. Redémarrage (même profil)");
    chrome = await startChrome(profile);
    await load(base);
    await openSoundSettings();
    expect(!(await checked(MAIN)) && (await ev("document.querySelector('.k-sounds .ksons__types').hidden")), "après redémarrage : général éteint, liste cachée");
    expect((await ev("window.KaonaSons.jouer('notify')")) === false, "tout coupé : aucun son");
    await click(MAIN);
    expect((await checked(MAIN)) && (await ev("!document.querySelector('.k-sounds .ksons__types').hidden")), "rallumé : la liste revient");
    expect(!(await checked(row("hover"))) && !(await checked(row("click"))), "Hover et Clicks toujours coupés");
    let others = true;
    for (const id of ["toggles", "notify", "feedback", "windows"]) others = others && (await checked(row(id)));
    expect(others, "les quatre autres types allumés");

    console.log("3. La fenêtre de la roue suit les réglages");
    await load(`${base}?window=overlay`);
    expect((await ev("window.KaonaSons.groupeCoupe('hover') && window.KaonaSons.groupeCoupe('click')")) === true, "roue : Hover et Clicks coupés");
    // jouer() refuses a type that is off before it even looks at the audio context.
    expect((await ev("window.KaonaSons.jouer('hover')")) === false && (await ev("window.KaonaSons.jouer('click')")) === false, "roue : jouer('hover') et jouer('click') refusés");
    expect((await ev("window.KaonaSons.groupeCoupe('toggles') === false && window.KaonaSons.couper() === false")) === true, "roue : sons allumés, type « Switches » actif");
    await stopChrome(chrome);
  } finally {
    srv.close();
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
  console.log("\n✓ Réglages des sons : survivent au redémarrage, suivis par la fenêtre de la roue, console vide");
}

main().catch((e) => {
  console.error("✗", e);
  process.exit(1);
});
