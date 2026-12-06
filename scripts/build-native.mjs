import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const csFile = path.join(root, "native", "wheel-hook.cs");
const exeFile = path.join(root, "native", "wheel-hook.exe");

export function buildNativeDaemon() {
  if (process.platform === "darwin") {
    const swiftSrc = path.join(root, "native", "wheel-hook-macos.swift");
    const macBin = path.join(root, "native", "wheel-hook-macos");
    if (fs.existsSync(swiftSrc)) {
      try {
        execFileSync(
          "swiftc",
          [
            "-O",
            "-framework",
            "Cocoa",
            "-framework",
            "ApplicationServices",
            "-framework",
            "CoreAudio",
            "-framework",
            "IOKit",
            "-framework",
            "ScreenCaptureKit",
            swiftSrc,
            "-o",
            macBin,
          ],
          { stdio: "inherit" }
        );
        fs.chmodSync(macBin, 0o755);
        console.log("[native:build] ✓ wheel-hook-macos compilé avec succès (CGEventTap + AXUIElement).");
      } catch (err) {
        console.warn("[native:build] swiftc non disponible, fallback raccourcis macOS activé.", err.message);
      }
    }
    return;
  }

  if (process.platform === "linux") {
    const pyScript = path.join(root, "native", "wheel-hook-linux.py");
    if (fs.existsSync(pyScript)) {
      try {
        fs.chmodSync(pyScript, 0o755);
      } catch {}
      console.log("[native:build] ✓ wheel-hook-linux.py prêt (evdev + HID++ 2.0 MX Master 3 + PipeWire).");
    }
    return;
  }

  if (process.platform !== "win32") {
    console.log("[native:build] Plateforme non-Windows détectée, compilation Win32 ignorée.");
    return;
  }

  // Skip rebuild only if exe is newer than wheel-hook.cs, build-native.mjs and build/icon.ico
  const selfFile = fileURLToPath(import.meta.url);
  const iconIcoCheck = path.join(root, "build", "icon.ico");
  if (fs.existsSync(exeFile)) {
    const csStat = fs.statSync(csFile);
    const selfStat = fs.statSync(selfFile);
    const icoMtime = fs.existsSync(iconIcoCheck) ? fs.statSync(iconIcoCheck).mtimeMs : 0;
    const exeStat = fs.statSync(exeFile);
    if (exeStat.mtimeMs >= Math.max(csStat.mtimeMs, selfStat.mtimeMs, icoMtime) && exeStat.size > 4096) {
      console.log("[native:build] wheel-hook.exe déjà à jour.");
      return;
    }
  }

  const cscCandidates = [
    "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
    "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe",
  ];
  const csc = cscCandidates.find((p) => fs.existsSync(p));
  if (!csc) {
    throw new Error("Compilateur C# Windows natif (csc.exe) introuvable.");
  }

  const fwDir = path.dirname(csc);
  const sysRuntimeDll = path.join(fwDir, "System.Runtime.dll");
  const winrtDll = path.join(fwDir, "System.Runtime.WindowsRuntime.dll");
  const winMediaWinmd = "C:\\Windows\\System32\\WinMetadata\\Windows.Media.winmd";
  const winFoundWinmd = "C:\\Windows\\System32\\WinMetadata\\Windows.Foundation.winmd";
  const winStorageWinmd = "C:\\Windows\\System32\\WinMetadata\\Windows.Storage.winmd";
  const winDevicesWinmd = "C:\\Windows\\System32\\WinMetadata\\Windows.Devices.winmd";
  const iconIco = path.join(root, "build", "icon.ico");

  const tmpExe = path.join(root, "native", "wheel-hook.tmp.exe");
  const baseArgs = [
    "/nologo",
    "/optimize+",
    "/target:winexe",
    ...(fs.existsSync(iconIco) ? [`/win32icon:${iconIco}`] : []),
    `/out:${tmpExe}`,
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    "/r:System.Management.dll",
    "/r:System.Web.Extensions.dll",
  ];

  // Try compiling with native Windows 10/11 SMTC WinRT + Storage streams (album cover thumbnails)
  let compiledWithSmtc = false;
  if (
    fs.existsSync(sysRuntimeDll) &&
    fs.existsSync(winrtDll) &&
    fs.existsSync(winMediaWinmd) &&
    fs.existsSync(winFoundWinmd)
  ) {
    try {
      const hasWinStorage = fs.existsSync(winStorageWinmd);
      const hasWinDevices = fs.existsSync(winDevicesWinmd);
      execFileSync(
        csc,
        [
          ...baseArgs,
          "/define:ENABLE_SMTC",
          ...(hasWinStorage ? ["/define:ENABLE_SMTC_THUMB", `/r:${winStorageWinmd}`] : []),
          ...(hasWinDevices ? ["/define:ENABLE_BLUETOOTH", `/r:${winDevicesWinmd}`] : []),
          `/r:${sysRuntimeDll}`,
          `/r:${winrtDll}`,
          `/r:${winMediaWinmd}`,
          `/r:${winFoundWinmd}`,
          csFile,
        ],
        { stdio: "pipe", windowsHide: true }
      );
      compiledWithSmtc = true;
    } catch (smtcErr) {
      const errOut = smtcErr?.stdout?.toString?.() || smtcErr?.stderr?.toString?.() || smtcErr?.message || "";
      console.warn("[native:build] Avertissement compilation WinRT SMTC:", errOut);
      compiledWithSmtc = false;
    }
  }

  if (!compiledWithSmtc) {
    execFileSync(csc, [...baseArgs, csFile], {
      stdio: "inherit",
      windowsHide: true,
    });
  }

  // Atomically replace wheel-hook.exe (stopping any running lock on native/wheel-hook.exe only AFTER compile succeeded)
  try {
    fs.copyFileSync(tmpExe, exeFile);
  } catch {
    try {
      execFileSync("taskkill.exe", ["/F", "/IM", "wheel-hook.exe"], { stdio: "ignore", windowsHide: true });
    } catch {}
    const waitUntil = Date.now() + 500;
    while (Date.now() < waitUntil) { /* brief unlock wait */ }
    fs.copyFileSync(tmpExe, exeFile);
  }
  try {
    fs.unlinkSync(tmpExe);
  } catch {}

  console.log(
    `[native:build] ✓ wheel-hook.exe compilé avec succès (${compiledWithSmtc ? "Win32 + CoreAudio + WinRT SMTC & Bluetooth" : "Win32 + CoreAudio"}).`
  );
}

buildNativeDaemon();
