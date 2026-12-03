#!/usr/bin/env node
// Electron fuses for the macOS and Linux builds (Windows: build-windows-installer.mjs).
// Same settings on every OS:
//  - no ELECTRON_RUN_AS_NODE, NODE_OPTIONS or --inspect: the shipped app cannot
//    be turned into a generic Node.js runner;
//  - the app is only ever loaded from resources/app.asar;
//  - macOS only: Electron refuses to start if the header of app.asar no longer
//    matches the hash written in Info.plist (ElectronAsarIntegrity).
//
// Linux: not compatible. Electron implements the asar integrity check on macOS
// and Windows only (https://www.electronjs.org/docs/latest/tutorial/asar-integrity);
// on Linux the fuse exists but nothing reads it, so turning it on would protect
// nothing. There the .deb puts app.asar in /opt/kaona-wheel, owned by root
// (dpkg-deb --root-owner-group): a program of the user's account cannot change it.
// Re-check this when moving to a newer Electron.
//
// Usage:
//   node scripts/apply-fuses.mjs linux "<install dir>/kaona-wheel-bin"
//   node scripts/apply-fuses.mjs macos "<path>/Kaona Wheel.app"
// On macOS, run it after every Info.plist edit and before codesign: changing
// the plist or the binary invalidates the signature.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { flipFuses, FuseVersion, FuseV1Options } from "@electron/fuses";
import { getRawHeader } from "@electron/asar";

const [, , mode, target] = process.argv;
if (!["macos", "linux"].includes(mode) || !target || !fs.existsSync(target)) {
  console.error('Usage: node scripts/apply-fuses.mjs <macos|linux> <"Kaona Wheel.app" | kaona-wheel-bin>');
  process.exit(1);
}

const integrity = mode === "macos";

if (integrity) {
  const asarPath = path.join(target, "Contents", "Resources", "app.asar");
  const plist = path.join(target, "Contents", "Info.plist");
  const hash = crypto.createHash("sha256").update(getRawHeader(asarPath).headerString).digest("hex");
  const value = JSON.stringify({ "Resources/app.asar": { algorithm: "SHA256", hash } });
  try {
    execFileSync("plutil", ["-remove", "ElectronAsarIntegrity", plist], { stdio: "ignore" });
  } catch {}
  execFileSync("plutil", ["-insert", "ElectronAsarIntegrity", "-json", value, plist]);
  console.log(`   Intégrité app.asar (SHA-256 de l’en-tête) : ${hash}`);
}

await flipFuses(target, {
  version: FuseVersion.V1,
  // macOS arm64 refuses a modified binary until it is signed again; the build
  // script signs the whole bundle right after, this keeps it launchable meanwhile.
  resetAdHocDarwinSignature: mode === "macos",
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: integrity,
});
console.log(`   Fuses Electron appliqués (${mode}${integrity ? ", intégrité app.asar" : ""}).`);
