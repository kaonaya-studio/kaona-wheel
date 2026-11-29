#!/usr/bin/env node
// Expérience Hybrid Analysis (29/11) : quatre formats de distribution Windows du MÊME dossier
// d'application (release/win-unpacked, construit par `npm run dist:win`), pour savoir si le score
// vient de l'installeur ou du moteur Chromium. Rien n'est publié.
//
//   npm run dist:win -- --no-kill                     (construit release/win-unpacked et release/installer.nsi)
//   node scripts/experience-ha/build-variants.mjs     (écrit release/experience-ha/*)
//
// ha1  NSIS actuel, recompilé depuis release/installer.nsi (référence)
// ha2  .zip portable du dossier de l'appli (diagnostic : Chromium seul, sans installeur)
// ha3  .msi (cible msi d'electron-builder, --prepackaged sur le même dossier)
// ha4  NSIS sans plugin : sans les pages Bienvenue et Fin (nsDialogs), même script sinon
//
// Identifiants inchangés : exécutable « Kaona Wheel.exe », dossier %LOCALAPPDATA%\Programs\Kaona Wheel.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const release = path.join(root, "release");
const appDir = path.join(release, "win-unpacked");
const outDir = path.join(release, "experience-ha");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const only = process.argv.slice(2);
const want = (k) => only.length === 0 || only.includes(k);

const makensis = [
  path.join(os.homedir(), "AppData", "Local", "tauri", "NSIS", "makensis.exe"),
  "C:\\Program Files (x86)\\NSIS\\makensis.exe",
  "C:\\Program Files\\NSIS\\makensis.exe",
].find((p) => fs.existsSync(p));

const sha256 = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const name = (n, ext) => path.join(outDir, `Kaona Wheel_${version}-ha${n}_x64${ext}`);

if (!fs.existsSync(path.join(appDir, "Kaona Wheel.exe"))) throw new Error("release/win-unpacked absent : npm run dist:win -- --no-kill");
const nsiPath = path.join(release, "installer.nsi");
const nsi = fs.readFileSync(nsiPath, "utf8").replace(/^\uFEFF/, "");
if (!nsi.includes(`VIProductVersion "${version}.0"`)) throw new Error(`release/installer.nsi n'est pas celui de ${version}`);
fs.mkdirSync(outDir, { recursive: true });

function compileNsis(script, outFile) {
  const withOut = script.replace(/^OutFile ".*"$/m, `OutFile "${outFile.replace(/\\/g, "\\\\")}"`);
  const tmp = path.join(outDir, path.basename(outFile, ".exe") + ".nsi");
  fs.writeFileSync(tmp, "\uFEFF" + withOut, "utf8");
  execFileSync(makensis, ["/V1", tmp], { stdio: ["ignore", "ignore", "inherit"] });
}

const done = [];
if (want("ha1")) {
  compileNsis(nsi, name(1, "-setup.exe"));
  done.push(name(1, "-setup.exe"));
}
if (want("ha4")) {
  // Sans nsDialogs : ni page Bienvenue, ni page Fin (case « Lancer » et sa fonction).
  const noPlugin = nsi
    .replace(/^!insertmacro MUI_PAGE_WELCOME\r?\n/m, "")
    .replace(/^!define MUI_FINISHPAGE_RUN .*\r?\n/m, "")
    .replace(/^!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow\r?\n/m, "")
    .replace(/^!insertmacro MUI_PAGE_FINISH\r?\n/m, "")
    .replace(/^Function FinishShow\r?\n[\s\S]*?^FunctionEnd\r?\n/m, "");
  for (const gone of ["MUI_PAGE_WELCOME", "MUI_PAGE_FINISH", "FinishShow"]) {
    if (noPlugin.includes(gone)) throw new Error(`ha4 : ${gone} encore présent`);
  }
  compileNsis(noPlugin, name(4, "-setup.exe"));
  done.push(name(4, "-setup.exe"));
}
if (want("ha2")) {
  // Archive portable : le dossier de l'appli tel quel, à la racine « Kaona Wheel\ ».
  const zip = name(2, ".zip");
  fs.rmSync(zip, { force: true });
  const stage = path.join(os.tmpdir(), `kw-ha2-${process.pid}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.cpSync(appDir, path.join(stage, "Kaona Wheel"), { recursive: true });
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-a", "-c", "-f", zip, "-C", stage, "Kaona Wheel"], { stdio: "inherit" });
  fs.rmSync(stage, { recursive: true, force: true });
  done.push(zip);
}
if (want("ha3")) {
  // .msi par utilisateur, même dossier d'installation et même exécutable.
  const cfgPath = path.join(outDir, "electron-builder-msi.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify(
      {
        appId: "Kaonaya.KaonaWheel",
        productName: "Kaona Wheel",
        executableName: "Kaona Wheel",
        copyright: "Copyright © 2026 Kaonaya",
        // Dossier « Kaona Wheel » (pas « kaona-wheel », le nom npm) et éditeur Kaonaya.
        extraMetadata: { name: "Kaona Wheel", author: { name: "Kaonaya" } },
        directories: { output: path.join(outDir, "eb-out") },
        win: { target: [{ target: "msi", arch: ["x64"] }], icon: path.join(root, "build", "icon.ico") },
        msi: { perMachine: false, oneClick: true, runAfterFinish: false, createDesktopShortcut: false, artifactName: `Kaona Wheel_${version}-ha3_x64.msi` },
      },
      null,
      2
    )
  );
  execFileSync("npx", ["-y", "electron-builder@26.0.12", "--prepackaged", appDir, "--win", "msi", "--x64", "--config", cfgPath, "--publish", "never"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    shell: true,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
  });
  const built = path.join(outDir, "eb-out", `Kaona Wheel_${version}-ha3_x64.msi`);
  fs.copyFileSync(built, name(3, ".msi"));
  fs.rmSync(path.join(outDir, "eb-out"), { recursive: true, force: true });
  done.push(name(3, ".msi"));
}

for (const f of done) {
  const st = fs.statSync(f);
  console.log(`${path.basename(f)}  ${(st.size / 1048576).toFixed(1)} Mo  sha256 ${sha256(f)}`);
}
