// "Hide from the Dock when minimized" (settings.hideDockWhenMinimized).
//
// macOS: once the Studio is minimized or closed, the Dock icon (and its
// running dot) goes away; the menu bar icon stays. It comes back as soon as
// the Studio is shown again.
// Windows: the minimized Studio leaves the taskbar (skipTaskbar) and comes
// back from the notification area icon. A closed Studio has no taskbar button.
// Linux: nothing to do.
//
// Every app.dock.hide()/show() of Kaona Wheel goes through this module, so the
// Studio, the tray and the settings never fight over it. The one other thing
// that touches the Dock, setVisibleOnAllWorkspaces() on macOS, is told to skip
// its process type switch while the Dock is hidden (allWorkspacesOptions in main.cjs).

/**
 * @param {object} deps
 * @param {string} [deps.platform]
 * @param {{ dock?: { hide: () => void, show: () => unknown } }} deps.app
 * @param {() => any} deps.getSettings
 */
function createDockVisibility({ platform = process.platform, app, getSettings }) {
  let dockHidden = false;

  const enabled = () => {
    try {
      return Boolean(getSettings() && getSettings().hideDockWhenMinimized === true);
    } catch {
      return false;
    }
  };

  function setDockVisible(visible) {
    if (platform !== "darwin" || !app || !app.dock) return;
    try {
      if (visible && dockHidden) {
        dockHidden = false;
        const p = app.dock.show();
        if (p && typeof p.catch === "function") p.catch(() => {});
      } else if (!visible && !dockHidden) {
        dockHidden = true;
        app.dock.hide();
      }
    } catch {}
  }

  function setTaskbarVisible(win, visible) {
    if (platform !== "win32" || !win) return;
    try {
      if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
      win.setSkipTaskbar(!visible);
    } catch {}
  }

  return {
    isDockHidden: () => dockHidden,

    /**
     * Minimize button of the Studio. true: handled here (macOS hides the
     * window instead of minimizing it into a Dock that is about to go away).
     */
    minimizeStudio(win) {
      if (!win || platform !== "darwin" || !enabled()) return false;
      try {
        win.hide();
      } catch {}
      setDockVisible(false);
      return true;
    },

    /** Studio "minimize" event (button, Cmd+M, Windows shortcut). */
    onStudioMinimized(win) {
      if (!enabled()) return;
      setTaskbarVisible(win, false);
      setDockVisible(false);
    },

    /** Studio about to be shown, restored or focused again. */
    onStudioShown(win) {
      setTaskbarVisible(win, true);
      setDockVisible(true);
    },

    /** Studio closed (kept in the background) or never opened at launch. */
    onStudioGone() {
      if (enabled()) setDockVisible(false);
    },

    /** Setting changed: apply it now. */
    onSettingChanged({ studioWin, studioVisible }) {
      if (!enabled()) {
        setTaskbarVisible(studioWin, true);
        setDockVisible(true);
        return;
      }
      if (!studioVisible) setDockVisible(false);
      if (studioWin && typeof studioWin.isMinimized === "function") {
        try {
          if (studioWin.isMinimized()) setTaskbarVisible(studioWin, false);
        } catch {}
      }
    },
  };
}

module.exports = { createDockVisibility };
