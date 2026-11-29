#!/usr/bin/env node
// Soumet des fichiers à Hybrid Analysis (environnement 160, Windows 10 64 bits) et suit leurs jobs.
// La clé est lue dans %USERPROFILE%\.kaona-secrets\hybrid-analysis-api-key.txt et n'est jamais affichée.
//   node scripts/experience-ha/submit.mjs submit <fichier>...     -> job_id et sha256 de chaque fichier
//   node scripts/experience-ha/submit.mjs state <job_id>...       -> état du bac à sable (IN_QUEUE, IN_PROGRESS, SUCCESS, ERROR)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const key = (process.env.HYBRID_ANALYSIS_API_KEY || fs.readFileSync(path.join(os.homedir(), ".kaona-secrets", "hybrid-analysis-api-key.txt"), "utf8")).trim();
const H = { "api-key": key, "User-Agent": "Falcon Sandbox", accept: "application/json" };
const B = "https://hybrid-analysis.com/api/v2";
const [cmd, ...args] = process.argv.slice(2);

if (cmd === "submit") {
  for (const file of args) {
    const form = new FormData();
    form.append("file", await fs.openAsBlob(file), path.basename(file));
    form.append("environment_id", "160");
    const res = await fetch(`${B}/submit/file`, { method: "POST", headers: H, body: form });
    const j = await res.json().catch(() => ({}));
    console.log(`${path.basename(file)} -> HTTP ${res.status} job ${j.job_id || "-"} sha256 ${j.sha256 || "-"}${j.message ? " : " + j.message : ""}`);
  }
} else if (cmd === "state") {
  for (const id of args) {
    const j = await (await fetch(`${B}/report/${id}/state`, { headers: H })).json().catch(() => ({}));
    console.log(`${id} ${j.state || "?"}${j.error ? " : " + j.error : ""}`);
  }
} else {
  console.error("usage : submit <fichier>... | state <job_id>...");
  process.exit(2);
}
