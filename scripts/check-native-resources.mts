// Native module (Windows): threads and handles stay flat across repeated work, the
// resource guard stops the process with exit code 70, and a second module for the
// same profile exits with code 71.
import assert from "node:assert/strict";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type Sample = { threads: number; handles: number };

function sample(pid: number): Sample {
  const out = execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `$q=Get-Process -Id ${pid}; "$($q.Threads.Count) $($q.HandleCount)"`],
    { encoding: "utf8" }
  ).trim();
  const [threads, handles] = out.split(" ").map(Number);
  return { threads, handles };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function startModule(exe: string, args: string[] = [], env: Record<string, string> = {}) {
  const proc = spawn(exe, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: { ...process.env, ...env } });
  const events: Record<string, any>[] = [];
  let buf = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (c: string) => {
    buf += c;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) events.push(JSON.parse(line));
    }
  });
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code)));
  const send = (o: Record<string, any>) => proc.stdin.write(JSON.stringify(o) + "\n");
  return { proc, events, exited, send };
}

async function waitFor(pred: () => boolean, ms: number, what: string) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`Délai dépassé : ${what}`);
    await sleep(50);
  }
}

export async function checkNativeResources(root: string): Promise<void> {
  if (process.platform !== "win32") return;
  const exe = path.join(root, "native", "wheel-hook.exe");

  // 1. Flat threads and handles across repeated rehooks and polling commands, three rounds.
  {
    const m = startModule(exe);
    try {
      await waitFor(() => m.events.some((e) => e.ev === "ready"), 8000, "ready");
      await sleep(1500);
      const rounds: Sample[] = [];
      for (let round = 0; round < 3; round++) {
        for (let i = 0; i < 150; i++) {
          m.send({ cmd: "rehook", reqId: `r${round}-${i}` });
          m.send({ cmd: "get_media", reqId: `m${round}-${i}` });
          m.send({ cmd: "get_brightness" });
          await sleep(30);
        }
        await sleep(2500);
        rounds.push(sample(m.proc.pid!));
      }
      const first = rounds[0];
      const last = rounds[rounds.length - 1];
      assert.ok(last.threads <= first.threads + 5, `Threads en hausse : ${first.threads} -> ${last.threads}`);
      assert.ok(last.handles <= first.handles + 60, `Handles en hausse : ${first.handles} -> ${last.handles}`);
      assert.ok(last.threads < 80, `Trop de threads : ${last.threads}`);
    } finally {
      m.proc.kill();
    }
    console.log("  ✓ Module natif : threads et handles stables après relances et interrogations répétées");
  }

  // 2. Resource guard: past the limit the module says so and exits with 70.
  {
    const m = startModule(exe, [], { KAONA_WHEEL_GUARD_MAX_THREADS: "4" });
    const code = await Promise.race([m.exited, sleep(15000).then(() => "timeout" as const)]);
    if (code === "timeout") m.proc.kill();
    assert.equal(code, 70, "Le garde-fou doit arrêter le module avec le code 70");
    assert.ok(m.events.some((e) => e.ev === "guard_exit"), "Événement guard_exit attendu");
    console.log("  ✓ Module natif : le garde-fou de ressources arrête le module (code 70) et le dit");
  }

  // 3. Same profile key: the second module refuses to start (71); another key is independent.
  {
    const key = `test${process.pid}`;
    const a = startModule(exe, ["--instance-key", key]);
    try {
      await waitFor(() => a.events.some((e) => e.ev === "ready"), 8000, "ready (1re instance)");
      const b = startModule(exe, ["--instance-key", key]);
      const codeB = await Promise.race([b.exited, sleep(10000).then(() => "timeout" as const)]);
      if (codeB === "timeout") b.proc.kill();
      assert.equal(codeB, 71, "Un second module pour le même profil doit sortir avec le code 71");
      assert.ok(b.events.some((e) => e.ev === "instance_conflict"), "Événement instance_conflict attendu");
      const c = startModule(exe, ["--instance-key", key + "x"]);
      try {
        await waitFor(() => c.events.some((e) => e.ev === "ready"), 8000, "ready (autre profil)");
      } finally {
        c.proc.kill();
      }
    } finally {
      a.proc.kill();
    }
    console.log("  ✓ Module natif : un seul module par profil (code 71), les autres profils restent indépendants");
  }

  // 4. Restart policy.
  const { createDaemonRestartPolicy, MAX_QUICK_EXITS } = require("../electron/daemon-restart.cjs");
  const pol = createDaemonRestartPolicy();
  assert.equal(pol.onExit(70, 1000).restart, false, "Code 70 : pas de relance");
  pol.reset();
  assert.equal(pol.onExit(71, 1000).restart, false, "Code 71 : pas de relance");
  pol.reset();
  const delays: number[] = [];
  for (let i = 0; i < MAX_QUICK_EXITS; i++) delays.push(pol.onExit(1, 500, 0).delayMs);
  assert.deepEqual(delays.slice(0, 4), [1000, 2000, 4000, 8000], "Relances de plus en plus espacées");
  assert.ok(Math.max(...delays) <= 30000, "Délai plafonné à 30 s");
  assert.equal(pol.onExit(1, 500, 0).restart, false, "Abandon après trop de sorties rapides");
  pol.reset();
  assert.equal(pol.onExit(1, 90_000, 0).delayMs, 1000, "Une longue exécution remet le compte à zéro");
  console.log("  ✓ Relance du module natif : espacée, plafonnée, sans relance après les codes 70 et 71");
}
