// IPC of the wheel configuration (wheel:*) and of single profiles (profile:*):
// bootstrap, save, reset, export/import of the whole configuration, export/import
// of one profile. The configuration itself stays in main.cjs; this module reads
// and replaces it through the injected functions.
//
// Imported files always go through config-guard.cjs (closed list of action types
// and fields) and through the approval store (sensitive actions from another
// machine are quarantined or confirmed before they can run).

// Settings that belong to this device or to its owner: never in a shareable export.
const DEVICE_ONLY_SETTINGS = [
  "paused",
  "clipboardPaused",
  "clipboardPrivacyGuard",
  "kaonaCloudAutoSync",
  "launchAtStartup",
  "startMinimized",
  "closeBehavior",
  "hideDockWhenMinimized",
  "excludedExes",
  "manualProfileOverride",
  "bugReportWebhookUrl",
  "onboardingCompleted",
];

/**
 * Shareable export: profiles, macros, theme and wheel settings, without the
 * device-only settings and without any item that contains an API key or token.
 * @returns {{ payload: object, removed: number }}
 */
function buildShareableExport(config, configGuard) {
  const allProfiles = config.profiles || [];
  const allMacros = config.macros || [];
  const profiles = allProfiles.filter((p) => !configGuard.containsSecretText(p));
  const macros = allMacros.filter((mc) => !configGuard.containsSecretText(mc));
  const removed = allProfiles.length - profiles.length + allMacros.length - macros.length;
  const settings = { ...config.settings };
  for (const key of DEVICE_ONLY_SETTINGS) delete settings[key];
  if (configGuard.containsSecretText(settings.tapAction)) delete settings.tapAction;
  return { payload: { version: config.version, settings, profiles, macros }, removed };
}

/** A .json or .kaonawheel.json path is kept as chosen; anything else gets .kaonawheel.json. */
function normalizeConfigExportPath(filePath) {
  return filePath.endsWith(".json") ? filePath : `${filePath}.kaonawheel.json`;
}

function profileFileSlug(prof) {
  return (
    String(prof.name || prof.id || "profile")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "profile"
  );
}

/**
 * Turns the content of a .kaonaprofile.json (envelope or bare profile) into a
 * profile ready to be added, or null when it is not a valid profile.
 */
function buildImportedProfile(raw, { configGuard, msgLocale, now = Date.now }) {
  const rawCandidate =
    raw && raw.profile && typeof raw.profile === "object"
      ? raw.profile
      : raw && typeof raw === "object" && Array.isArray(raw.ring1)
        ? raw
        : null;
  const cleanId =
    rawCandidate && typeof rawCandidate.id === "string" && rawCandidate.id && rawCandidate.id !== "global"
      ? rawCandidate.id.slice(0, 120)
      : `prof_${now()}`;
  // Closed list of action types and fields: see config-guard.cjs
  const candidate = rawCandidate ? configGuard.sanitizeProfile({ ...rawCandidate, id: cleanId }) : null;
  if (!candidate || !Array.isArray(candidate.ring1)) return null;
  return {
    id: cleanId,
    name: String(candidate.name || msgLocale("Profil Importé", "Imported Profile")).slice(0, 60),
    icon: String(candidate.icon || "Sparkles"),
    isDefault: false,
    enabled: candidate.enabled !== false,
    matchExes: Array.isArray(candidate.matchExes) ? candidate.matchExes.map(String) : [],
    matchTitles: Array.isArray(candidate.matchTitles) ? candidate.matchTitles.map(String) : [],
    matchChildExes: Array.isArray(candidate.matchChildExes) ? candidate.matchChildExes.map(String) : [],
    ring1: Array.isArray(candidate.ring1) ? candidate.ring1 : [],
    ring2: Array.isArray(candidate.ring2) ? candidate.ring2 : [],
    ...(Array.isArray(candidate.stashedRing1) ? { stashedRing1: candidate.stashedRing1 } : {}),
    ...(candidate.mouseButtons && typeof candidate.mouseButtons === "object"
      ? { mouseButtons: candidate.mouseButtons }
      : {}),
  };
}

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => object} deps.getConfig
 * @param {(config: object) => void} deps.setConfig
 * @param {() => void} deps.applyConfig  persist, resync the daemon and the tray, broadcast config:updated
 * @param {() => object} deps.buildBootstrap  the wheel:getBootstrap payload
 * @param {(next: object, opts?: object) => object} deps.deepMergeConfig
 * @param {object} deps.defaultConfig
 * @param {object} deps.configGuard  config-guard.cjs
 * @param {object} deps.approvals  { listUntrustedSensitive, getLocallyTrustedFingerprints, confirmImportOfSensitive, quarantineSensitive, releaseSensitive }
 * @param {object} deps.dialog  Electron dialog
 * @param {() => any} deps.getParentWindow
 * @param {() => string} deps.getDocumentsDir
 * @param {(filePath: string) => any} deps.readImportedJsonFile
 * @param {(filePath: string, text: string) => void} deps.writeTextFile
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {object} deps.path  node:path
 * @param {() => number} [deps.now]
 */
function registerConfigIpc(ipcMain, deps) {
  const { configGuard, approvals, dialog, msgLocale } = deps;
  const now = deps.now || Date.now;

  /** Sensitive items from elsewhere: "cancel", or the user's choice applied. */
  async function vetSensitive(incoming, summaryLine) {
    const untrusted = approvals.listUntrustedSensitive(incoming, approvals.getLocallyTrustedFingerprints());
    if (untrusted.length === 0) return "none";
    const choice = await approvals.confirmImportOfSensitive(untrusted, summaryLine);
    if (choice === "cancel") return "cancel";
    if (choice === "ask") approvals.quarantineSensitive(untrusted);
    else approvals.releaseSensitive(untrusted);
    return choice;
  }

  ipcMain.handle("wheel:getBootstrap", () => deps.buildBootstrap());

  ipcMain.handle("wheel:saveConfig", (_e, nextConfig) => {
    deps.setConfig(configGuard.stripUnsafeIconUrls(deps.deepMergeConfig(nextConfig, { isRuntimeSave: true })));
    deps.applyConfig();
    return deps.getConfig();
  });

  ipcMain.handle("wheel:resetDefaults", () => {
    deps.setConfig(JSON.parse(JSON.stringify(deps.defaultConfig)));
    deps.applyConfig();
    return deps.getConfig();
  });

  ipcMain.handle("wheel:exportConfig", async () => {
    const parent = deps.getParentWindow();
    const kind = await dialog.showMessageBox(parent, {
      type: "question",
      title: "Kaona Wheel",
      message: msgLocale("Que voulez-vous exporter ?", "What do you want to export?"),
      detail: msgLocale(
        "Export à partager : profils, macros, thème et réglages de la roue. Sans bloc-notes, extraits, historique de la pipette ni réglages propres à cet appareil ; les éléments qui contiennent une clé d'API ou un jeton sont retirés.\n\nSauvegarde complète : tout, y compris le bloc-notes et les extraits. À garder pour vous.",
        "Shareable export: profiles, macros, theme and wheel settings. No scratchpad, snippets, eyedropper history or device-specific settings; items containing an API key or token are removed.\n\nFull backup: everything, including the scratchpad and snippets. Keep it to yourself."
      ),
      buttons: [
        msgLocale("Annuler", "Cancel"),
        msgLocale("Export à partager", "Shareable export"),
        msgLocale("Sauvegarde complète", "Full backup"),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (kind.response === 0) return { ok: false };
    const shareable = kind.response === 1;
    const res = await dialog.showSaveDialog(parent, {
      title: msgLocale("Exporter la configuration Kaona Wheel", "Export Kaona Wheel configuration"),
      defaultPath: deps.path.join(
        deps.getDocumentsDir(),
        msgLocale("ma-configuration.kaonawheel.json", "kaona-wheel-config.kaonawheel.json")
      ),
      filters: [
        {
          name: msgLocale("Configuration Kaona Wheel", "Kaona Wheel Configuration"),
          extensions: ["kaonawheel.json", "json"],
        },
      ],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    const outPath = normalizeConfigExportPath(res.filePath);
    const config = deps.getConfig();
    let payload = config;
    let removed = 0;
    if (shareable) ({ payload, removed } = buildShareableExport(config, configGuard));
    deps.writeTextFile(outPath, JSON.stringify(payload, null, 2));
    return { ok: true, filePath: outPath, shareable, removed };
  });

  ipcMain.handle("wheel:importConfig", async () => {
    const parent = deps.getParentWindow();
    const res = await dialog.showOpenDialog(parent, {
      title: msgLocale(
        "Importer une configuration Kaona Wheel (.kaonawheel.json)",
        "Import Kaona Wheel configuration (.kaonawheel.json)"
      ),
      properties: ["openFile"],
      filters: [{ name: msgLocale("Configuration Kaona Wheel", "Kaona Wheel Configuration"), extensions: ["json"] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      const raw = deps.readImportedJsonFile(res.filePaths[0]);
      let incoming;
      try {
        incoming = configGuard.sanitizeImportedConfig(raw, deps.getConfig());
      } catch {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas une configuration Kaona Wheel valide.",
            "This JSON file is not a valid Kaona Wheel configuration."
          ),
        };
      }
      const summaryLine = msgLocale(
        `Remplacer votre configuration par ce fichier ? Vos profils, macros, extraits, notes et réglages (déclencheur compris) seront remplacés par ${incoming.profiles.length} profil(s) importé(s).`,
        `Replace your configuration with this file? Your profiles, macros, snippets, notes and settings (trigger included) will be replaced by ${incoming.profiles.length} imported profile(s).`
      );
      const vetted = await vetSensitive(incoming, summaryLine);
      if (vetted === "cancel") return { ok: false };
      if (vetted === "none") {
        const confirm = await dialog.showMessageBox(parent, {
          type: "question",
          title: "Kaona Wheel",
          message: summaryLine,
          buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Importer", "Import")],
          defaultId: 1,
          cancelId: 0,
          noLink: true,
        });
        if (confirm.response !== 1) return { ok: false };
      }
      deps.setConfig(deps.deepMergeConfig(incoming));
      deps.applyConfig();
      return { ok: true, config: deps.getConfig() };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("profile:exportSingle", async (_e, profileId) => {
    const prof = (deps.getConfig().profiles || []).find((p) => p && p.id === profileId);
    if (!prof) return { ok: false, error: msgLocale("Profil introuvable.", "Profile not found.") };
    const res = await dialog.showSaveDialog(deps.getParentWindow(), {
      title: msgLocale(`Exporter le profil « ${prof.name} »`, `Export profile "${prof.name}"`),
      defaultPath: deps.path.join(deps.getDocumentsDir(), `${profileFileSlug(prof)}.kaonaprofile.json`),
      filters: [{ name: msgLocale("Profil Kaona Wheel", "Kaona Wheel Profile"), extensions: ["kaonaprofile.json", "json"] }],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    const outPath = res.filePath.endsWith(".json") ? res.filePath : `${res.filePath}.kaonaprofile.json`;
    const envelope = {
      schema: "kaona-wheel-profile-v1",
      version: deps.defaultConfig.version,
      exportedAt: new Date(now()).toISOString(),
      profile: prof,
    };
    deps.writeTextFile(outPath, JSON.stringify(envelope, null, 2));
    return { ok: true, filePath: outPath };
  });

  ipcMain.handle("profile:importSingle", async () => {
    const res = await dialog.showOpenDialog(deps.getParentWindow(), {
      title: msgLocale(
        "Importer un profil Kaona Wheel (.kaonaprofile.json)",
        "Import Kaona Wheel profile (.kaonaprofile.json)"
      ),
      properties: ["openFile"],
      filters: [{ name: msgLocale("Profil Kaona Wheel", "Kaona Wheel Profile"), extensions: ["json"] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      const importedProf = buildImportedProfile(deps.readImportedJsonFile(res.filePaths[0]), {
        configGuard,
        msgLocale,
        now,
      });
      if (!importedProf) {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas un profil Kaona Wheel valide.",
            "This JSON file is not a valid Kaona Wheel profile."
          ),
        };
      }
      const vetted = await vetSensitive(
        { profiles: [importedProf] },
        msgLocale(`Importer le profil « ${importedProf.name} » ?`, `Import profile "${importedProf.name}"?`)
      );
      if (vetted === "cancel") return { ok: false };
      const config = deps.getConfig();
      // A default profile is never replaced by an import with the same id.
      const existingIdx = (config.profiles || []).findIndex((p) => p && p.id === importedProf.id && !p.isDefault);
      if (existingIdx >= 0) config.profiles[existingIdx] = importedProf;
      else config.profiles.push(importedProf);
      if (Array.isArray(config.deletedProfileIds)) {
        config.deletedProfileIds = config.deletedProfileIds.filter((id) => id !== importedProf.id);
      }
      deps.applyConfig();
      return { ok: true, config: deps.getConfig(), profile: importedProf };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });
}

module.exports = {
  DEVICE_ONLY_SETTINGS,
  buildShareableExport,
  normalizeConfigExportPath,
  profileFileSlug,
  buildImportedProfile,
  registerConfigIpc,
};
