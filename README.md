# Kaona Wheel

**Kaona Wheel** (`v2.5.3`) est le menu radial ultra-rapide, gestionnaire de gestes **Logitech MX Master 3 / 3S**, **Studio de Macros**, **Drop Shelf** et hub de mini-outils productivité de la suite **Kaona** sur **Windows**, **macOS** et **Ubuntu / Linux**.

## Fonctionnalités clés

- **3 modes d’interaction instantanés (`0 ms`, sans voler le focus clavier)** :
  - **Hold, Point, Release** : centré sous le curseur `(x, y)` (multi-écrans & DPI-aware PerMonitorV2, recalage intelligent aux bords).
  - **Flick Éclair (`< 110 ms`, `> 38 px`)** : exécution immédiate en mémoire musculaire sans latence visuelle.
  - **Tap-to-Lock (`< 180 ms`)** : verrouille la roue ouverte (clic, pavé `1`–`9`, flèches, `Tab` / molette verticale, `Échap`).
- **Multi-anneaux concentriques & Push-Past** :
  - **Anneau 1 (interne)** contextuel + **Anneau 2 (externe)** global (4 à 12 tranches configurables).
  - **Push-Past** : sous-éventail d’actions (`sub_fan`) ou **Radial Arc Slider** temps réel (`arc_slider` : Volume CoreAudio, Luminosité, Scrub Média) pilotable au glisser ou via la **molette horizontale du pouce MX Master 3 (`WM_MOUSEHWHEEL`)**.
- **Hub Central Vivant** : Now Playing Windows SMTC en direct (titre, artiste, Play/Pause/Précédent/Suivant), profil d’application détecté et aperçu de l’action survolée.
- **Studio de Macros (Record & Replay)** : capture bas niveau (`KeyDown`/`KeyUp`, clics souris, molettes, délais réels), timeline drag & drop, normalisation Turbo `15 ms`, snippets dynamiques (`{clipboard}`, `{date}`, `{time}`, `{enter}`) et modes `1×`, `N×`, `Tant que maintenu` ou `Boucle Toggle` (coupe-circuit matériel `Échap` / `Pause`).
- **Mini-Outils Productivité & Pont Kaona** : Presse-papiers intelligent (60 entrées texte + images, épinglage, collage direct), Window Snapper Win32 DWM, Pipette couleur écran (`HEX` / `RGB` / `OKLCH`), Scratchpad, Pomodoro, Calculatrice express et raccourcis directs vers **Kaona Capture**, **Kaona Speech**, **Kaona PDF**, **Kaona Music**, **Kaona Video** et **Kaona Darkroom**.

## Commandes

```bash
# Développement en direct (Vite + démon C# natif + Electron)
npm run dev

# Suite de vérification complète (géométrie radiale, profils, démon Win32 SMTC, TypeScript)
npm run check

# Build de production
npm run build

# Installeur Windows NSIS + app.asar (release/Kaona Wheel_2.5.3_x64-setup.exe)
npm run dist:win

# Bundle macOS .app + .zip (release/mac/Kaona-Wheel-2.5.3-macOS.zip)
npm run dist:mac

# Paquet Debian / Ubuntu .deb (release/linux/kaona-wheel_2.5.3_amd64.deb)
npm run dist:deb
```

## Licence

Kaona Wheel est publié sous la **Functional Source License 1.1, avec Apache 2.0 comme licence future** (`FSL-1.1-ALv2`, voir [LICENSE.md](LICENSE.md)). Vous pouvez lire, compiler, modifier et utiliser le code, chez vous comme au travail. Vous ne pouvez pas vous en servir pour un produit ou un service concurrent. Deux ans après sa publication, chaque version passe sous Apache 2.0.

Kaona Wheel is licensed under the Functional Source License 1.1, Apache 2.0 Future License (`FSL-1.1-ALv2`). See [LICENSE.md](LICENSE.md).

Le nom et le logo « Kaona » ne sont pas couverts par cette licence. / The Kaona name and logo are not licensed.
