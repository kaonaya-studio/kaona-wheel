// macOS update check, on top of the SHA-256 and the Ed25519 signature
// (HANDOFFS/17 rule 5): the downloaded .zip is extracted to a fresh private
// folder, and the single .app inside must pass
//   codesign --verify --deep --strict -R=<requirement>
// where the requirement pins a Developer ID Application certificate issued by
// Apple to Team ID P5XGV7D886. Only that verified copy is then shown to the user;
// the zip itself is never opened. Any failure: everything extracted is deleted.

const nodeFs = require("node:fs");
const nodeOs = require("node:os");
const path = require("node:path");

const KAONA_TEAM_ID = "P5XGV7D886";

/**
 * Designated-requirement style check: Apple root, Developer ID intermediate
 * (1.2.840.113635.100.6.2.6), Developer ID Application leaf
 * (1.2.840.113635.100.6.1.13), and our Team ID as the leaf's OU.
 */
function developerIdRequirement(teamId = KAONA_TEAM_ID) {
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error("invalid Team ID");
  return (
    "anchor apple generic" +
    " and certificate 1[field.1.2.840.113635.100.6.2.6] exists" +
    " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" +
    ` and certificate leaf[subject.OU] = "${teamId}"`
  );
}

/**
 * @param {string} zipPath  downloaded archive (already SHA-256 and Ed25519 checked)
 * @param {object} deps
 * @param {(file: string, args: string[], opts?: object) => Promise<any>} deps.execFileAsync
 * @param {object} [deps.fs]
 * @param {string} [deps.tmpDir]
 * @param {string} [deps.teamId]
 * @returns {Promise<{ ok: true, appPath: string, dir: string } | { ok: false, error: string }>}
 */
async function verifyMacUpdateArchive(zipPath, deps) {
  const fs = deps.fs || nodeFs;
  const teamId = deps.teamId || KAONA_TEAM_ID;
  if (!/\.zip$/i.test(zipPath)) return { ok: false, error: "not a .zip archive" };
  let dir = null;
  const fail = (error) => {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
    return { ok: false, error };
  };
  try {
    dir = fs.mkdtempSync(path.join(deps.tmpDir || nodeOs.tmpdir(), "kaona-wheel-verify-"));
    await deps.execFileAsync("/usr/bin/ditto", ["-x", "-k", zipPath, dir], { timeout: 120000 });
    const apps = fs.readdirSync(dir).filter((n) => n.endsWith(".app"));
    const others = fs.readdirSync(dir).filter((n) => !n.endsWith(".app") && n !== "__MACOSX");
    if (apps.length !== 1 || others.length > 0) return fail("the archive must hold exactly one .app");
    const appPath = path.join(dir, apps[0]);
    const st = fs.lstatSync(appPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return fail("the .app is not a folder");
    await deps.execFileAsync(
      "/usr/bin/codesign",
      ["--verify", "--deep", "--strict", `-R=${developerIdRequirement(teamId)}`, appPath],
      { timeout: 120000 }
    );
    return { ok: true, appPath, dir };
  } catch (err) {
    return fail(String(err && err.message ? err.message : err));
  }
}

module.exports = { KAONA_TEAM_ID, developerIdRequirement, verifyMacUpdateArchive };
