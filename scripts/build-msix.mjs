// Microsoft Store package (MSIX) for Kaona Wheel: `npm run dist:msix`.
//
// Separate from the NSIS installer (`npm run dist:win`, scripts/build-windows-installer.mjs),
// which stays the direct download. Output: release/msix/Kaona Wheel_<version>_x64.msix
// (release/ is ignored by git).
//
// Same conventions as Kaona Files (kaona-pdf, branch feat/kaona-files-msix): identity
// Kaonaya.KaonaWheel, publisher CN=Kaonaya / Kaonaya, runFullTrust only, no startup task,
// Windows 10 1809+, en-US and fr-FR, Store tiles in build/appx (scripts/make-store-icons.py).
// Wheel has no electron-builder: the app folder is the one the NSIS build makes
// (stageWindowsApp: asar integrity, fuses, version info), packed with the Windows SDK's
// makepri / makeappx.
//
// The package is left unsigned: Partner Center re-signs it with the Microsoft Store certificate
// at certification (HANDOFFS/19 §3). Its identity must then match the values Partner Center
// gives for the reserved app name; set them without editing this file:
//   KAONA_MSIX_IDENTITY_NAME   Package/Identity/Name       (default Kaonaya.KaonaWheel)
//   KAONA_MSIX_PUBLISHER       Package/Identity/Publisher  (default CN=Kaonaya)
// To sideload a local test build, sign it with a test certificate whose subject equals the
// publisher (signtool sign /fd SHA256 /f test.pfx ...) and trust that certificate first,
// in a Windows Sandbox (a-lire/store-msix-kaona-wheel.md), never on this PC.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const msixDir = path.join(root, "release", "msix");
const layoutDir = path.join(msixDir, "layout");
const appxAssetsDir = path.join(root, "build", "appx");

export const MSIX_DEFAULTS = {
  identityName: "Kaonaya.KaonaWheel",
  publisher: "CN=Kaonaya",
  publisherDisplayName: "Kaonaya",
  applicationId: "KaonaWheel",
  displayName: "Kaona Wheel",
  description: "Kaona Wheel: radial menu, mouse gestures and macros for Windows",
  // Background of the icon master (build/icon-master-512.png, pixel 2,2)
  backgroundColor: "#269d96",
  languages: ["en-US", "fr-FR"],
  minVersion: "10.0.17763.0",
  maxVersionTested: "10.0.19041.0",
};

const xmlEscape = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** "2.5.10" -> "2.5.10.0" (MSIX wants four numbers, each 0-65535). */
export function msixVersion(version) {
  const parts = String(version).split("-")[0].split(".").map((n) => Number.parseInt(n, 10));
  while (parts.length < 4) parts.push(0);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 65535)) {
    throw new Error(`Version invalide pour MSIX : ${version}`);
  }
  return parts.join(".");
}

/**
 * AppxManifest.xml, laid out like the one electron-builder wrote for Kaona Files.
 * Only runFullTrust; no windows.startupTask (nothing starts Wheel after install: R1/R3),
 * no protocol or file type (Wheel registers none).
 */
export function buildAppxManifest({ version, identityName, publisher } = {}) {
  const o = { ...MSIX_DEFAULTS, identityName: identityName || MSIX_DEFAULTS.identityName, publisher: publisher || MSIX_DEFAULTS.publisher };
  const resources = o.languages.map((l) => `    <Resource Language="${l}" />`).join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<Package
   xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
   xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
   xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"
   xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
   xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
   IgnorableNamespaces="uap5">
  <Identity Name="${xmlEscape(o.identityName)}"
    ProcessorArchitecture="x64"
    Publisher="${xmlEscape(o.publisher)}"
    Version="${msixVersion(version)}" />
  <Properties>
    <DisplayName>${xmlEscape(o.displayName)}</DisplayName>
    <PublisherDisplayName>${xmlEscape(o.publisherDisplayName)}</PublisherDisplayName>
    <Description>${xmlEscape(o.description)}</Description>
    <Logo>assets\\StoreLogo.png</Logo>
  </Properties>
  <Resources>
${resources}
  </Resources>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="${o.minVersion}" MaxVersionTested="${o.maxVersionTested}" />
  </Dependencies>
  <Capabilities>
    <rescap:Capability Name="runFullTrust"/>
  </Capabilities>
  <Applications>
    <Application Id="${o.applicationId}" Executable="app\\Kaona Wheel.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
       BackgroundColor="${o.backgroundColor}"
       DisplayName="${xmlEscape(o.displayName)}"
       Square150x150Logo="assets\\Square150x150Logo.png"
       Square44x44Logo="assets\\Square44x44Logo.png"
       Description="${xmlEscape(o.description)}">
        <uap:DefaultTile Wide310x150Logo="assets\\Wide310x150Logo.png" Square310x310Logo="assets\\LargeTile.png" Square71x71Logo="assets\\SmallTile.png" />
      </uap:VisualElements>
      <!-- "Start with Windows" for the Store build. Off by default: Windows only runs it once the user
           turns "Kaona Wheel" on in Settings > Apps > Startup (a Run registry key written by a packaged
           app is private to the package and never read at sign-in). Nothing starts after installation. -->
      <Extensions>
        <uap5:Extension Category="windows.startupTask" Executable="app\\Kaona Wheel.exe" EntryPoint="Windows.FullTrustApplication">
          <uap5:StartupTask TaskId="KaonaWheelStartup" Enabled="false" DisplayName="Kaona Wheel" />
        </uap5:Extension>
      </Extensions>
    </Application>
  </Applications>
</Package>
`;
}

/** makepri / makeappx of the Windows SDK installed here (newest version with an x64 makeappx). */
function findWindowsKit() {
  if (process.env.KAONA_WINDOWS_KITS_PATH) return process.env.KAONA_WINDOWS_KITS_PATH;
  const kitsBin = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
  return (fs.existsSync(kitsBin) ? fs.readdirSync(kitsBin) : [])
    .filter((v) => /^10\.\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .reverse()
    .map((v) => path.join(kitsBin, v, "x64"))
    .find((dir) => fs.existsSync(path.join(dir, "makeappx.exe")) && fs.existsSync(path.join(dir, "makepri.exe")));
}

async function main() {
  if (process.platform !== "win32") throw new Error("dist:msix se construit sous Windows (Windows SDK).");
  const kit = findWindowsKit();
  if (!kit) throw new Error("Windows SDK introuvable (makeappx.exe / makepri.exe). Installez le Windows 10 SDK.");
  if (!fs.existsSync(path.join(appxAssetsDir, "StoreLogo.png"))) {
    throw new Error("build/appx manquant : lancez `python scripts/make-store-icons.py`.");
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const { stageWindowsApp } = await import("./build-windows-installer.mjs");

  console.log("1. Application Windows dans release/msix/layout/app (même préparation que l’installeur NSIS)...");
  fs.rmSync(layoutDir, { recursive: true, force: true });
  await stageWindowsApp(path.join(layoutDir, "app"), { forStore: true });

  console.log("2. Manifeste, tuiles et ressources Store...");
  fs.cpSync(appxAssetsDir, path.join(layoutDir, "assets"), { recursive: true });
  const manifest = buildAppxManifest({
    version: pkg.version,
    identityName: process.env.KAONA_MSIX_IDENTITY_NAME,
    publisher: process.env.KAONA_MSIX_PUBLISHER,
  });
  fs.writeFileSync(path.join(layoutDir, "AppxManifest.xml"), manifest, "utf8");

  // resources.pri indexes the manifest and the tiles only (as electron-builder does), never app/.
  const priDir = path.join(msixDir, "pri");
  fs.rmSync(priDir, { recursive: true, force: true });
  fs.mkdirSync(priDir, { recursive: true });
  fs.cpSync(path.join(layoutDir, "assets"), path.join(priDir, "assets"), { recursive: true });
  fs.copyFileSync(path.join(layoutDir, "AppxManifest.xml"), path.join(priDir, "AppxManifest.xml"));
  const makepri = path.join(kit, "makepri.exe");
  const priConfig = path.join(priDir, "priconfig.xml");
  execFileSync(makepri, ["createconfig", "/cf", priConfig, "/dq", "en-US", "/pv", "10.0.0", "/o"], { stdio: "ignore", windowsHide: true });
  execFileSync(
    makepri,
    ["new", "/pr", priDir, "/cf", priConfig, "/mn", path.join(priDir, "AppxManifest.xml"), "/of", path.join(priDir, "resources.pri"), "/o"],
    { stdio: "ignore", windowsHide: true }
  );
  for (const f of fs.readdirSync(priDir).filter((n) => /^resources.*\.pri$/i.test(n))) {
    fs.copyFileSync(path.join(priDir, f), path.join(layoutDir, f));
  }
  fs.rmSync(priDir, { recursive: true, force: true });

  console.log("3. Paquet MSIX (non signé : Partner Center le re-signe)...");
  const out = path.join(msixDir, `Kaona Wheel_${pkg.version}_x64.msix`);
  fs.rmSync(out, { force: true });
  execFileSync(path.join(kit, "makeappx.exe"), ["pack", "/d", layoutDir, "/p", out, "/o"], { stdio: ["ignore", "ignore", "inherit"], windowsHide: true });
  console.log("✓", out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
