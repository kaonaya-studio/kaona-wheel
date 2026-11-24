// Approval of actions that came from a file or from the cloud.
//
// Fingerprints of imported/synced actions able to run a program, a command or
// typed keystrokes are kept in a local "pending" list (never exported nor
// synced). Each one is confirmed by the user, command shown in clear, before
// its first execution.
//
// Written without any dependency on Kaona Wheel itself: the caller injects the
// file path, the config reader, the dialog API and the translations, so the
// module can be reused by other Kaona apps and loaded from scripts/check.mts.

const fs = require("node:fs");

/**
 * @param {object} deps
 * @param {() => string} deps.getStorePath  path of pending-approvals.json
 * @param {{ collectSensitive: (cfg: any) => Array<{ fp: string, kind: string, detail: string }> }} deps.configGuard
 * @param {() => any} deps.getConfig  current local config
 * @param {{ showMessageBox: Function }} deps.dialog  Electron dialog (or a test double)
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {() => any} [deps.getParentWindow]  window to attach the import prompt to
 * @param {string} [deps.appName]
 */
function createApprovalStore({ getStorePath, configGuard, getConfig, dialog, msgLocale, getParentWindow, appName = "Kaona Wheel" }) {
  let pending = null;
  const promptsInFlight = new Set();

  function getPendingApprovals() {
    if (pending) return pending;
    pending = new Set();
    try {
      const parsed = JSON.parse(fs.readFileSync(getStorePath(), "utf8"));
      if (Array.isArray(parsed)) {
        for (const fp of parsed) if (typeof fp === "string") pending.add(fp);
      }
    } catch {}
    return pending;
  }

  function persistPendingApprovals() {
    try {
      fs.writeFileSync(getStorePath(), JSON.stringify(Array.from(getPendingApprovals())), "utf8");
    } catch (err) {
      console.error(`[${appName}] Failed to save pending approvals:`, err);
    }
  }

  /** Fingerprints the user already runs on this device (present locally and not pending). */
  function getLocallyTrustedFingerprints() {
    const p = getPendingApprovals();
    const trusted = new Set();
    for (const item of configGuard.collectSensitive(getConfig())) {
      if (!p.has(item.fp)) trusted.add(item.fp);
    }
    return trusted;
  }

  /** Sensitive items of `incoming` that this device has never run. */
  function listUntrustedSensitive(incoming, trusted) {
    return configGuard.collectSensitive(incoming).filter((item) => !trusted.has(item.fp));
  }

  function quarantineSensitive(items) {
    if (!items || items.length === 0) return;
    const p = getPendingApprovals();
    for (const item of items) p.add(item.fp);
    persistPendingApprovals();
  }

  /** The user explicitly allowed these items (import of their own file). */
  function releaseSensitive(items) {
    const p = getPendingApprovals();
    let changed = false;
    for (const item of items || []) changed = p.delete(item.fp) || changed;
    if (changed) persistPendingApprovals();
  }

  function sensitiveKindLabel(kind) {
    switch (kind) {
      case "cli":
        return msgLocale("Commande", "Command");
      case "app":
        return msgLocale("Programme", "Program");
      case "url":
        return msgLocale("Lien", "Link");
      case "text":
        return msgLocale("Texte tapé", "Typed text");
      case "macro":
        return "Macro";
      default:
        return msgLocale("Fichier", "File");
    }
  }

  /**
   * Gate placed in front of every sink. Resolves true when the item may run:
   * it is not pending, or the user approves it now. A second trigger while the
   * prompt is open is refused instead of being queued.
   */
  async function ensureSensitiveApproved(descriptor) {
    if (!descriptor) return true;
    const p = getPendingApprovals();
    if (!p.has(descriptor.fp)) return true;
    if (promptsInFlight.has(descriptor.fp)) return false;
    promptsInFlight.add(descriptor.fp);
    try {
      const res = await dialog.showMessageBox({
        type: "warning",
        title: appName,
        message: msgLocale(
          "Cette action vient d'un fichier importé ou de la synchronisation. L'autoriser sur cet appareil ?",
          "This action comes from an imported file or from sync. Allow it on this device?"
        ),
        detail: `${sensitiveKindLabel(descriptor.kind)} :\n\n${descriptor.detail}`,
        buttons: [
          msgLocale("Ne pas exécuter", "Do not run"),
          msgLocale("Autoriser et exécuter", "Allow and run"),
        ],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (res.response !== 1) return false;
      p.delete(descriptor.fp);
      persistPendingApprovals();
      return true;
    } catch {
      return false;
    } finally {
      promptsInFlight.delete(descriptor.fp);
    }
  }

  /**
   * Shown before an import is applied when the file carries actions this device
   * has never run. Returns "cancel" | "ask" | "trust".
   */
  async function confirmImportOfSensitive(items, summaryLine) {
    const shown = items.slice(0, 12).map((item) => {
      const text = item.detail.replace(/\s+/g, " ");
      return `• ${sensitiveKindLabel(item.kind)} : ${text.length > 160 ? text.slice(0, 160) + "…" : text}`;
    });
    if (items.length > shown.length) {
      shown.push(msgLocale(`… et ${items.length - shown.length} autres`, `… and ${items.length - shown.length} more`));
    }
    const options = {
      type: "warning",
      title: appName,
      message: summaryLine,
      detail:
        msgLocale(
          `Ce fichier contient ${items.length} action(s) qui lancent un programme, une commande ou une macro :`,
          `This file contains ${items.length} action(s) that launch a program, a command or a macro:`
        ) +
        "\n\n" +
        shown.join("\n") +
        "\n\n" +
        msgLocale(
          "N'autorisez tout que si ce fichier vient de vous.",
          "Only allow everything if this file is your own."
        ),
      buttons: [
        msgLocale("Annuler", "Cancel"),
        msgLocale("Importer, demander à la première utilisation", "Import, ask on first use"),
        msgLocale("Importer et tout autoriser", "Import and allow everything"),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    };
    const parent = getParentWindow ? getParentWindow() : null;
    const res =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
    return res.response === 2 ? "trust" : res.response === 1 ? "ask" : "cancel";
  }

  return {
    getPendingApprovals,
    getLocallyTrustedFingerprints,
    listUntrustedSensitive,
    quarantineSensitive,
    releaseSensitive,
    sensitiveKindLabel,
    ensureSensitiveApproved,
    confirmImportOfSensitive,
  };
}

module.exports = { createApprovalStore };
