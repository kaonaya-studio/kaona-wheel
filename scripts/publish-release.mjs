#!/usr/bin/env node
// Publishes the Kaona Wheel installers of the current version to kaona-api (app "wheel"), with
// their Ed25519 signatures (.sig, scripts/sign-update.mjs), then updates the manifest.
//
//   node scripts/publish-release.mjs --dry-run              show what would be sent, send nothing
//   KAONA_RELEASE_NOTES="- …" node scripts/publish-release.mjs   installers + .sig, then the manifest
//   node scripts/publish-release.mjs --only windows-x86_64  only these platforms (others kept)
//
// Files looked for (only those present are sent), and their published names:
//   release/Kaona Wheel_<v>_x64-setup.exe       -> KaonaWheel_<v>_windows-x86_64.exe     (windows-x86_64)
//   release/mac/Kaona-Wheel-<v>-macOS.zip       -> KaonaWheel_<v>_darwin-aarch64.zip     (darwin-aarch64)
//   release/linux/kaona-wheel_<v>_amd64.deb     -> KaonaWheel_<v>_linux-x86_64-deb.deb   (linux-x86_64-deb)
//
// Addresses are read from the environment, then from .env.local (see .env.example).
// Address and token: scripts/publish-endpoint.mjs. KAONA_API_ADMIN_URL (e.g. https://admin.example.com:8443)
// takes every PUT; without it, the public address KAONA_API_URL (required, no default).
// Token: KAONA_UPDATES_TOKEN_WHEEL (Wheel's own), else KAONA_UPDATES_TOKEN, else the shared one with
// a warning (UPDATES_TOKEN); each also as a _FILE path, no default location; never printed. Through the public address, files over 95 MB go to the server host (KAONA_UPLOAD_HOST, an SSH name) by scp and are handed
// to the update server there (KAONA_UPLOAD_API_URL), the token going through stdin.
// Nothing is sent unless every installer carries a valid .sig of this version: the app refuses
// unsigned updates. A published name is never reused with other bytes: a new build means a new version.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localEnv } from "./local-env.mjs";
import { describeTarget, isDryRun, resolvePublishTarget, resolveUpdatesToken, uploadRoute } from "./publish-endpoint.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const APP = "wheel";

/** Installers of `version` found in `releaseDir`, with their published names. */
export function wheelCandidates({ version, releaseDir, exists = fs.existsSync, only = null }) {
  const list = [
    { platform: "windows-x86_64", local: `Kaona Wheel_${version}_x64-setup.exe`, remote: `KaonaWheel_${version}_windows-x86_64.exe` },
    { platform: "darwin-aarch64", local: path.join("mac", `Kaona-Wheel-${version}-macOS.zip`), remote: `KaonaWheel_${version}_darwin-aarch64.zip` },
    { platform: "linux-x86_64-deb", local: path.join("linux", `kaona-wheel_${version}_amd64.deb`), remote: `KaonaWheel_${version}_linux-x86_64-deb.deb` },
  ];
  return list
    .map((c) => ({ ...c, localPath: path.join(releaseDir, c.local) }))
    .filter((c) => exists(c.localPath))
    .filter((c) => !only || only.includes(c.platform));
}

/** Manifest sent to PUT /v1/updates/wheel/manifest (kaona-api adds sha256, version and dates). */
export function buildManifest({ version, notes, entries, now = new Date() }) {
  const platforms = {};
  for (const e of entries) platforms[e.platform] = { file: e.remote, signature: `sha256:${e.sha256}` };
  return { version, pub_date: now.toISOString(), notes, platforms };
}

function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

async function main(argv, env) {
  let target;
  try {
    target = resolvePublishTarget(env, { legacyVar: "KAONA_API_URL" });
  } catch (err) {
    console.error(err.message);
    return 1;
  }
  const API_BASE = target.base;
  const UPLOAD_HOST = env.KAONA_UPLOAD_HOST || "";
  const UPLOAD_API = (env.KAONA_UPLOAD_API_URL || "").trim().replace(/\/+$/, "");
  const dryRun = isDryRun(argv, env);
  const onlyIdx = argv.indexOf("--only");
  const only = onlyIdx >= 0 && argv[onlyIdx + 1] ? argv[onlyIdx + 1].split(",").map((s) => s.trim()) : null;
  const tokenInfo = resolveUpdatesToken(env);
  const TOKEN = tokenInfo.token;
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const notes = String(env.KAONA_RELEASE_NOTES || "").trim();

  const items = wheelCandidates({ version, releaseDir: path.join(ROOT, "release"), only });
  if (!items.length) {
    console.error(`Aucun installeur Kaona Wheel ${version} dans release/.`);
    return 1;
  }
  const verify = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "sign-update.mjs"), "verify", "--release-version", version, ...items.map((i) => i.localPath)],
    { encoding: "utf8" }
  );
  if (verify.status !== 0) {
    console.error(verify.stdout + verify.stderr);
    console.error("Signature .sig absente ou invalide : rien n'est envoyé (node scripts/sign-update.mjs sign <installeur>).");
    return 1;
  }

  if (dryRun) {
    for (const line of describeTarget(APP, target, tokenInfo)) console.log(line);
  } else {
    if (!TOKEN) {
      console.error("Jeton de publication absent : poser KAONA_UPDATES_TOKEN_WHEEL (ou KAONA_UPDATES_TOKEN, UPDATES_TOKEN), ou sa forme _FILE.");
      return 1;
    }
    if (!notes) {
      console.error("KAONA_RELEASE_NOTES vide : 3 ou 4 lignes « - … » attendues (l'écran de mise à jour en montre 4).");
      return 1;
    }
    if (target.via === "admin") {
      // The admin address may be reachable from some networks only: stop before sending anything rather than half-publish.
      const ok = await fetch(`${API_BASE}/healthz`, { signal: AbortSignal.timeout(10000) }).then((r) => r.ok, () => false);
      if (!ok) {
        console.error(`Port admin injoignable : ${API_BASE}/healthz (le serveur est-il joignable depuis ce PC ?). Rien n'a été publié.`);
        return 1;
      }
    }
    if (tokenInfo.warning) console.warn(`⚠ ${tokenInfo.warning}`);
    console.log(`Publication sur ${API_BASE} (${target.via === "admin" ? "port admin" : "adresse publique"}), jeton : ${tokenInfo.source}`);
  }

  async function uploadDirect(localPath, remoteName) {
    const res = await fetch(`${API_BASE}/v1/updates/${APP}/files/${encodeURIComponent(remoteName)}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/octet-stream" },
      body: fs.readFileSync(localPath),
    });
    if (!res.ok) throw new Error(`Envoi refusé (${res.status}) : ${await res.text()}`);
    return res.json();
  }

  function uploadViaHost(localPath, remoteName) {
    if (!UPLOAD_HOST || !UPLOAD_API) throw new Error("KAONA_UPLOAD_HOST et KAONA_UPLOAD_API_URL requis pour un envoi par le serveur (voir .env.example).");
    const remote = `/tmp/kaona-update-${process.pid}-${remoteName.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    const scp = spawnSync("scp", ["-q", localPath, `${UPLOAD_HOST}:${remote}`], { stdio: "inherit" });
    if (scp.status !== 0) throw new Error(`scp vers ${UPLOAD_HOST} impossible`);
    const url = `${UPLOAD_API}/v1/updates/${APP}/files/${encodeURIComponent(remoteName)}`;
    const put = spawnSync("ssh", [UPLOAD_HOST, `curl -sS -f -X PUT -H @- --data-binary @'${remote}' '${url}'; s=$?; rm -f '${remote}'; exit $s`], {
      input: `Authorization: Bearer ${TOKEN}\n`,
      encoding: "utf8",
    });
    if (put.status !== 0) throw new Error(`Envoi via l’hôte refusé : ${((put.stdout || "") + (put.stderr || "")).slice(0, 300)}`);
    return JSON.parse(put.stdout);
  }

  const entries = [];
  for (const item of items) {
    const sha256 = sha256File(item.localPath);
    const size = fs.statSync(item.localPath).size;
    const via = uploadRoute(size, target, env);
    console.log(`${dryRun ? "[dry-run] " : ""}${item.remote}  ${(size / 1048576).toFixed(1)} Mo  sha256:${sha256}  (${via}) + .sig → ${item.platform}`);
    if (!dryRun) {
      const up = via === "host" ? uploadViaHost(item.localPath, item.remote) : await uploadDirect(item.localPath, item.remote);
      if (up.sha256 && up.sha256 !== sha256) throw new Error(`Empreinte différente côté serveur : ${up.sha256}`);
      await uploadDirect(`${item.localPath}.sig`, `${item.remote}.sig`);
      console.log("  ✓ installeur et .sig envoyés");
    }
    entries.push({ ...item, sha256 });
  }

  const manifest = buildManifest({ version, notes: notes || "(KAONA_RELEASE_NOTES à remplir)", entries });
  if (dryRun) {
    console.log("[dry-run] manifeste :", JSON.stringify(manifest, null, 2));
    return 0;
  }
  const res = await fetch(`${API_BASE}/v1/updates/${APP}/manifest`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(manifest),
  });
  if (!res.ok) throw new Error(`Manifeste refusé (${res.status}) : ${await res.text()}`);
  console.log(`✓ Manifeste ${APP} ${version} publié (${Object.keys(manifest.platforms).join(", ")})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), localEnv(process.env)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`✗ ${err.message}`);
      process.exit(1);
    }
  );
}
