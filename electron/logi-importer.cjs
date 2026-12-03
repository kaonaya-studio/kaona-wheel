const fs = require("fs");
const path = require("path");
const os = require("os");

const HID_MOD_TO_KEY = {
  224: "Ctrl",
  225: "Shift",
  226: "Alt",
  227: "Win",
  228: "RightCtrl",
  229: "RightShift",
  230: "RightAlt",
  231: "Win",
};

const HID_USAGE_TO_KEY = {
  4: "A", 5: "B", 6: "C", 7: "D", 8: "E", 9: "F", 10: "G", 11: "H", 12: "I",
  13: "J", 14: "K", 15: "L", 16: "M", 17: "N", 18: "O", 19: "P", 20: "Q", 21: "R",
  22: "S", 23: "T", 24: "U", 25: "V", 26: "W", 27: "X", 28: "Y", 29: "Z",
  30: "1", 31: "2", 32: "3", 33: "4", 34: "5", 35: "6", 36: "7", 37: "8", 38: "9", 39: "0",
  40: "Enter", 41: "Escape", 42: "Backspace", 43: "Tab", 44: "Space",
  45: ")", 46: "=",
  58: "F1", 59: "F2", 60: "F3", 61: "F4", 62: "F5", 63: "F6",
  64: "F7", 65: "F8", 66: "F9", 67: "F10", 68: "F11", 69: "F12",
  70: "PrintScreen", 73: "Insert", 74: "Home", 75: "PageUp", 76: "Delete", 77: "End", 78: "PageDown",
  79: "Right", 80: "Left", 81: "Down", 82: "Up",
  104: "F13", 105: "F14", 106: "F15", 107: "F16", 108: "F17", 109: "F18",
  110: "F19", 111: "F20", 112: "F21", 113: "F22", 114: "F23", 115: "F24",
};

function convertLogiCardToAction(card, kaonaSpeechShortcuts = {}) {
  if (!card || typeof card !== "object") {
    return {
      label: "Aucune action",
      summary: "Non assigné",
      icon: "CircleDot",
      action: { type: "shortcut", keys: ["Win", "Tab"] },
    };
  }

  const macro = card.macro || {};
  const mType = macro.type || "";

  if (mType === "OPEN_FILE_FOLDER" && macro.openFileFolder && macro.openFileFolder.path) {
    const p = String(macro.openFileFolder.path);
    const base = path.basename(p).replace(/\.(bat|exe|cmd|lnk)$/i, "");
    const isPriv = /(incognito|inprivate|private)/i.test(base);
    return {
      label: isPriv ? "Private Browsing" : base,
      summary: p,
      icon: isPriv ? "Globe" : "FolderOpen",
      action: {
        type: "open_target",
        targetKind: "file",
        target: p,
      },
    };
  }

  if (mType === "SYSTEM" && macro.system) {
    const sysAct = macro.system.action;
    if (sysAct === "TASK_VIEW") {
      return {
        label: "Affichage des tâches",
        summary: "Win + Tab (Bureaux virtuels)",
        icon: "Layers",
        action: { type: "system_action", actionId: "task_view" },
      };
    }
    if (sysAct === "SHOW_RADIAL_MENU") {
      return {
        label: "Action Ring (Menu Radial)",
        summary: "Menu Radial d’édition (Couper/Copier/Coller/Undo)",
        icon: "Compass",
        action: { type: "shortcut", keys: ["Ctrl", "C"] },
      };
    }
    if (sysAct === "LOCK") {
      return {
        label: "Verrouiller PC",
        summary: "Win + L",
        icon: "Shield",
        action: { type: "system_action", actionId: "lock_pc" },
      };
    }
    if (sysAct === "SWITCH_APPS") {
      return {
        label: "Basculer Application",
        summary: "Alt + Tab",
        icon: "Layers",
        action: { type: "shortcut", keys: ["Alt", "Tab"] },
      };
    }
    if (sysAct === "MAXIMIZE") {
      return {
        label: "Maximiser Fenêtre",
        summary: "Plein écran",
        icon: "Maximize2",
        action: { type: "window_snap", snapMode: "maximize" },
      };
    }
    if (sysAct === "MINIMIZE") {
      return {
        label: "Minimiser Fenêtre",
        summary: "Réduire",
        icon: "Minimize2",
        action: { type: "window_snap", snapMode: "minimize" },
      };
    }
  }

  if (mType === "MEDIA" && macro.media) {
    const u = macro.media.usage;
    if (u === "PLAY_PAUSE") {
      return {
        label: "Lecture / Pause",
        summary: "Média Play/Pause",
        icon: "Play",
        action: { type: "media", mediaCmd: "play_pause" },
      };
    }
    if (u === "VOLUME_UP") {
      return {
        label: "Volume +",
        summary: "Augmenter le volume",
        icon: "Volume2",
        action: { type: "shortcut", keys: ["VolumeUp"] },
      };
    }
    if (u === "VOLUME_DOWN") {
      return {
        label: "Volume −",
        summary: "Baisser le volume",
        icon: "VolumeX",
        action: { type: "shortcut", keys: ["VolumeDown"] },
      };
    }
    if (u === "NEXT_TRACK") {
      return {
        label: "Piste suivante",
        summary: "Média Suivant",
        icon: "SkipForward",
        action: { type: "media", mediaCmd: "next" },
      };
    }
    if (u === "PREVIOUS_TRACK") {
      return {
        label: "Piste précédente",
        summary: "Média Précédent",
        icon: "SkipBack",
        action: { type: "media", mediaCmd: "prev" },
      };
    }
  }

  if (mType === "MOUSE" && macro.mouse) {
    if (macro.mouse.action === "WIN_BACK") {
      return {
        label: "Précédent",
        summary: "Alt + Gauche",
        icon: "ArrowLeft",
        action: { type: "shortcut", keys: ["Alt", "Left"] },
      };
    }
    if (macro.mouse.action === "WIN_FORWARD") {
      return {
        label: "Suivant",
        summary: "Alt + Droite",
        icon: "ArrowRight",
        action: { type: "shortcut", keys: ["Alt", "Right"] },
      };
    }
    return {
      label: "Clic Molette (MB3)",
      summary: "Bouton central",
      icon: "Mouse",
      action: { type: "shortcut", keys: ["Ctrl", "T"] },
    };
  }

  if (mType === "KEYSTROKE" && macro.keystroke) {
    const ks = macro.keystroke;
    const keys = [];
    for (const mod of ks.modifiers || []) {
      const mk = HID_MOD_TO_KEY[mod];
      if (mk && !keys.includes(mk)) keys.push(mk);
    }
    let mainKey = null;
    if (ks.displayCharacter) {
      mainKey = ks.displayCharacter;
    } else if (ks.code && HID_USAGE_TO_KEY[ks.code]) {
      mainKey = HID_USAGE_TO_KEY[ks.code];
    } else if (ks.virtualKeyId && /^VK_([A-Z0-9]+)$/i.test(ks.virtualKeyId)) {
      const m = ks.virtualKeyId.replace(/^VK_/i, "");
      if (!["LMENU", "RMENU", "LCONTROL", "RCONTROL", "LSHIFT", "RSHIFT", "LWIN", "RWIN"].includes(m)) {
        mainKey = m;
      }
    }
    if (mainKey && !keys.includes(mainKey)) {
      keys.push(mainKey);
    }

    const chordStr = keys.join("+");
    const normChord = keys.map((k) => k.toLowerCase()).sort().join("+");
    const hfNorm = String(kaonaSpeechShortcuts.handsfree || "Ctrl+Shift+Alt")
      .split("+")
      .map((k) => k.trim().toLowerCase())
      .sort()
      .join("+");

    if (normChord && normChord === hfNorm) {
      return {
        label: "Dictée Kaona Flow",
        summary: `${chordStr} (Mains Libres Kaona Flow)`,
        icon: "Mic",
        isKaonaSpeechDictation: true,
        keys,
        action: { type: "kaona_speech", mode: "handsfree" },
      };
    }

    if (chordStr === "Win+K") {
      return {
        label: "Cast & Bluetooth (Win+K)",
        summary: "Win + K (Connexion rapide)",
        icon: "Monitor",
        keys,
        action: { type: "system_action", actionId: "cast_connect" },
      };
    }

    return {
      label: macro.actionName && macro.actionName !== "keyboard_none" ? macro.actionName : chordStr || "Raccourci",
      summary: chordStr || "Raccourci clavier",
      icon: "Command",
      keys,
      action: { type: "shortcut", keys: keys.length > 0 ? keys : ["F14"] },
    };
  }

  return {
    label: card.name || "Action Logi",
    summary: card.id || "Action",
    icon: "Zap",
    action: { type: "shortcut", keys: ["Win", "Tab"] },
  };
}

function convertLogiMacroInfo(mInfo) {
  if (!mInfo || !Array.isArray(mInfo.cards) || mInfo.cards.length === 0) return null;
  const steps = [];
  for (const c of mInfo.cards) {
    const mc = c.macro || {};
    if (mc.type === "KEYSTROKE" && mc.keystroke) {
      const parsed = convertLogiCardToAction(c);
      if (parsed.keys && parsed.keys.length > 0) {
        steps.push({
          id: `lm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type: "chord",
          keys: parsed.keys,
          delayMs: 21,
        });
      }
    } else if (mc.type === "INPUT_SEQUENCE" && mc.inputSequence) {
      const defDelay = mc.inputSequence.defaultDelay || 21;
      for (const cl of mc.inputSequence.componentLists || []) {
        let nextDelay = defDelay;
        for (const comp of cl.components || []) {
          if (comp.delay && typeof comp.delay.durationMs === "number") {
            nextDelay = comp.delay.durationMs;
          } else if (comp.keyboard) {
            const kb = comp.keyboard;
            const kName =
              HID_USAGE_TO_KEY[kb.hidUsage] ||
              HID_MOD_TO_KEY[kb.hidUsage] ||
              (kb.displayName === "Windows" ? "Win" : kb.displayName) ||
              "Space";
            steps.push({
              id: `lm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              type: kb.isDown ? "key_down" : "key_up",
              key: kName,
              delayMs: nextDelay,
            });
            nextDelay = defDelay;
          }
        }
      }
    }
  }
  if (steps.length === 0) return null;
  const rawName = mInfo.name && mInfo.name !== "Untitled" ? mInfo.name : null;
  const autoLabel =
    rawName ||
    steps
      .filter((s) => s.type === "key_down" || s.type === "chord")
      .map((s) => (s.type === "chord" ? s.keys.join("+") : s.key))
      .join(" + ");

  return {
    id: `logi_${mInfo.id}`,
    name: `Logi · ${autoLabel || "Macro"}`,
    description: `Importée de Logi Options+ (${mInfo.usageCount || 0} utilisations)`,
    macroType: "fixed_delay",
    playbackMode: "once",
    repeatCount: 1,
    coordMode: "relative_cursor",
    steps,
  };
}

// Only the shortcut keys Wheel uses are read from Kaona Speech's settings table,
// never the rest of it (audit 02/12, P2-5).
const KAONA_SPEECH_SHORTCUT_KEYS = [
  "shortcut_ptt",
  "shortcut_ptt_alt",
  "shortcut_handsfree",
  "shortcut_vision_aware",
  "shortcut_prompt_architect",
  "shortcut_command",
  "shortcut_quick_rephrase",
  "shortcut_paste_last",
];
const KAONA_SPEECH_SHORTCUTS_SQL = `SELECT key, value FROM settings WHERE key IN (${KAONA_SPEECH_SHORTCUT_KEYS.map((k) => `'${k}'`).join(", ")})`;

async function inspectLogiOptionsAndKaonaSpeech(requestFromDaemon, extraOpts = {}) {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const logiBaseDirs =
    process.platform === "win32"
      ? [path.join(localAppData, "LogiOptionsPlus")]
      : process.platform === "darwin"
        ? [
            path.join(home, "Library", "Application Support", "LogiOptionsPlus"),
            "/Library/Application Support/LogiOptionsPlus",
          ]
        : [path.join(home, ".config", "LogiOptionsPlus")];
  const logiDir = logiBaseDirs.find((d) => fs.existsSync(d)) || logiBaseDirs[0];
  const logiSettingsDb = path.join(logiDir, "settings.db");
  const logiMacrosDb = path.join(logiDir, "macros.db");
  const extraDbPaths = Array.isArray(extraOpts.extraKaonaFlowDbPaths)
    ? extraOpts.extraKaonaFlowDbPaths.filter((p) => typeof p === "string" && p.trim())
    : [];
  const kaonaFlowDbCandidates = [
    ...extraDbPaths,
    ...(process.platform === "win32"
      ? [
          path.join(localAppData, "KaonaSpeech", "kaona_flow.sqlite"),
          path.join(appData, "Kaona Speech", "kaona_flow.sqlite"),
          path.join(appData, "kaona-speech", "kaona_flow.sqlite"),
        ]
      : process.platform === "darwin"
        ? [
            path.join(home, "Library", "Application Support", "KaonaSpeech", "kaona_flow.sqlite"),
            path.join(home, "Library", "Application Support", "kaona-flow", "kaona_flow.sqlite"),
            path.join(home, "Library", "Application Support", "com.kaona.speech", "kaona_flow.sqlite"),
          ]
        : [
            path.join(home, ".config", "KaonaSpeech", "kaona_flow.sqlite"),
            path.join(home, ".local", "share", "KaonaSpeech", "kaona_flow.sqlite"),
            path.join(home, ".config", "kaona-flow", "kaona_flow.sqlite"),
            path.join(home, ".local", "share", "kaona-flow", "kaona_flow.sqlite"),
          ]),
  ];
  const kaonaFlowDb = kaonaFlowDbCandidates.find((p) => fs.existsSync(p)) || null;

  const kaonaSpeechShortcuts = {
    ptt: "RightCtrl",
    pttAlt: "Ctrl+Win",
    handsfree: "Ctrl+Shift+Alt",
    visionAware: "Alt+!",
    promptArchitect: "Alt+Shift+A",
    commandRewrite: "Alt+:",
    quickRephrase: "Alt+;",
    pasteLast: "Shift+Alt+Z",
  };

  if (kaonaFlowDb && requestFromDaemon) {
    const kfResp = await requestFromDaemon(
      {
        cmd: "read_sqlite_query",
        dbPath: kaonaFlowDb,
        sql: KAONA_SPEECH_SHORTCUTS_SQL,
      },
      2000
    );
    if (kfResp && Array.isArray(kfResp.rows)) {
      const clean = (v) => String(v || "").replace(/^"|"$/g, "");
      for (const r of kfResp.rows) {
        if (r.key === "shortcut_ptt" && r.value) kaonaSpeechShortcuts.ptt = clean(r.value);
        if (r.key === "shortcut_ptt_alt" && r.value) kaonaSpeechShortcuts.pttAlt = clean(r.value);
        if (r.key === "shortcut_handsfree" && r.value) kaonaSpeechShortcuts.handsfree = clean(r.value);
        if (r.key === "shortcut_vision_aware" && r.value) kaonaSpeechShortcuts.visionAware = clean(r.value);
        if (r.key === "shortcut_prompt_architect" && r.value) kaonaSpeechShortcuts.promptArchitect = clean(r.value);
        if (r.key === "shortcut_command" && r.value) kaonaSpeechShortcuts.commandRewrite = clean(r.value);
        if (r.key === "shortcut_quick_rephrase" && r.value) kaonaSpeechShortcuts.quickRephrase = clean(r.value);
        if (r.key === "shortcut_paste_last" && r.value) kaonaSpeechShortcuts.pasteLast = clean(r.value);
      }
    }
  }

  const summary = {
    foundLogiOptions: fs.existsSync(logiSettingsDb),
    foundKaonaSpeech: !!kaonaFlowDb,
    deviceModel: "Logitech MX Master 3",
    thumbMode: "unknown",
    thumbBoundToKey: null,
    thumbGestures: null,
    otherButtons: {},
    actionRing: [],
    importedMacros: [],
    kaonaSpeechShortcuts,
  };

  if (!summary.foundLogiOptions || !requestFromDaemon) {
    return summary;
  }

  const settingsResp = await requestFromDaemon(
    {
      cmd: "read_sqlite_query",
      dbPath: logiSettingsDb,
      sql: "SELECT file FROM data LIMIT 1",
    },
    2500
  );

  if (settingsResp && Array.isArray(settingsResp.rows) && settingsResp.rows[0]?.file) {
    try {
      const settingsJson = JSON.parse(settingsResp.rows[0].file);
      const profKey = Object.keys(settingsJson).find((k) => k.startsWith("profile-"));
      const prof = profKey ? settingsJson[profKey] : null;
      const assignments = (prof && prof.assignments) || [];

      const bySlot = {};
      for (const a of assignments) {
        if (a && a.slotId) bySlot[a.slotId] = a.card;
      }

      // Inspect MX Master 3 Thumb Button (c195)
      const thumbSlotKey = Object.keys(bySlot).find((k) => k.includes("mx-master") && k.endsWith("_c195"));
      const thumbCard = thumbSlotKey ? bySlot[thumbSlotKey] : null;

      if (thumbCard) {
        if (thumbCard.attribute === "ONE_OF" && thumbCard.nestedCards) {
          const activeMode = thumbCard.selectedNestedCard || "custom_gesture";
          summary.thumbMode = activeMode;
          const modeCard = thumbCard.nestedCards[activeMode];
          if (modeCard && modeCard.nestedCards) {
            const nc = modeCard.nestedCards;
            summary.thumbGestures = {
              click: convertLogiCardToAction(nc.click, kaonaSpeechShortcuts),
              up: convertLogiCardToAction(nc.up, kaonaSpeechShortcuts),
              right: convertLogiCardToAction(nc.right, kaonaSpeechShortcuts),
              down: convertLogiCardToAction(nc.down, kaonaSpeechShortcuts),
              left: convertLogiCardToAction(nc.left, kaonaSpeechShortcuts),
            };
          }
        } else {
          // Thumb button directly assigned to a keystroke (e.g. F14 for Kaona Wheel!)
          const direct = convertLogiCardToAction(thumbCard, kaonaSpeechShortcuts);
          summary.thumbMode = "direct_keystroke";
          summary.thumbBoundToKey = (direct.keys || []).join("+") || direct.summary;
        }
      }

      // Inspect other MX Master 3 buttons
      const findMxCard = (suffix) => {
        const k = Object.keys(bySlot).find((s) => s.includes("mx-master") && s.endsWith(suffix));
        return k ? bySlot[k] : null;
      };
      if (findMxCard("_c86")) summary.otherButtons.forward = convertLogiCardToAction(findMxCard("_c86"), kaonaSpeechShortcuts);
      if (findMxCard("_c83")) summary.otherButtons.back = convertLogiCardToAction(findMxCard("_c83"), kaonaSpeechShortcuts);
      if (findMxCard("_c196")) summary.otherButtons.topShift = convertLogiCardToAction(findMxCard("_c196"), kaonaSpeechShortcuts);
      if (findMxCard("_c82")) summary.otherButtons.middle = convertLogiCardToAction(findMxCard("_c82"), kaonaSpeechShortcuts);

      // Inspect Logi Action Ring (radial-menu-virtual-device)
      for (let slotNum = 408; slotNum <= 415; slotNum++) {
        const rk = `radial-menu-virtual-device-10000000_c${slotNum}`;
        if (bySlot[rk] && bySlot[rk].attribute !== "FOLDER") {
          summary.actionRing.push(convertLogiCardToAction(bySlot[rk], kaonaSpeechShortcuts));
        }
      }
    } catch (err) {
      console.error("[Kaona Wheel] Logi settings parse error:", err);
    }
  }

  if (fs.existsSync(logiMacrosDb)) {
    const macrosResp = await requestFromDaemon(
      {
        cmd: "read_sqlite_query",
        dbPath: logiMacrosDb,
        sql: "SELECT file FROM data LIMIT 1",
      },
      2000
    );
    if (macrosResp && Array.isArray(macrosResp.rows) && macrosResp.rows[0]?.file) {
      try {
        const macrosJson = JSON.parse(macrosResp.rows[0].file);
        const list = (macrosJson.macro_infos && macrosJson.macro_infos.macroInfos) || [];
        const seenNames = new Set();
        for (const m of list) {
          const converted = convertLogiMacroInfo(m);
          if (converted && !seenNames.has(converted.name)) {
            seenNames.add(converted.name);
            summary.importedMacros.push(converted);
          }
        }
      } catch (err) {
        console.error("[Kaona Wheel] Logi macros parse error:", err);
      }
    }
  }

  return summary;
}

module.exports = {
  inspectLogiOptionsAndKaonaSpeech,
  KAONA_SPEECH_SHORTCUT_KEYS,
  KAONA_SPEECH_SHORTCUTS_SQL,
};
