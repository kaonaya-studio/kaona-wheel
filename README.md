<p align="center">
  <img src="public/app-icon.png" alt="Kaona Wheel" width="112" height="112">
</p>

<h1 align="center">Kaona Wheel</h1>

<p align="center">
  Un menu circulaire qui s'ouvre sous votre curseur : vos applis, vos réglages et vos macros à un geste.
</p>

<p align="center">
  <img alt="Windows | macOS | Ubuntu" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Ubuntu-2b2b2b?style=flat-square">
  <img alt="Electron 45" src="https://img.shields.io/badge/electron-45-2b2b2b?style=flat-square">
  <img alt="React + TypeScript" src="https://img.shields.io/badge/react-typescript-2b2b2b?style=flat-square">
  <a href="LICENSE.md"><img alt="Licence FSL-1.1-ALv2" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-2b2b2b?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://kaona.lucasmoreau.fr/kaona-wheel"><b>Télécharger</b></a> ·
  <a href="#compiler-depuis-le-code">Compiler</a> ·
  <a href="#english">English</a>
</p>

![La roue ouverte au-dessus du Studio](docs/screenshots/roue-ouverte.webp)

| Roue et gestes | Macros |
| --- | --- |
| ![Réglage des tranches de la roue et catalogue d'actions](docs/screenshots/roue-et-gestes.webp) | ![Studio de macros avec sa séquence d'étapes](docs/screenshots/macros.webp) |
| **Profils par logiciel** | **Mini-outils** |
| ![Profils qui changent la roue selon l'appli au premier plan](docs/screenshots/profils.webp) | ![Presse-papiers, pipette et accès aux autres applis Kaona](docs/screenshots/mini-outils.webp) |

<sub>Captures prises avec des données de démonstration.</sub>

---

## Ce qu'elle fait

- **S'ouvre sous le curseur** : maintenez un raccourci ou un bouton de souris, visez, relâchez. Un geste rapide suffit une fois la roue apprise.
- **Deux anneaux** : jusqu'à 12 tranches par anneau, des sous-menus en éventail et des curseurs en arc (volume, luminosité, lecture).
- **Une roue par logiciel** : la roue change selon l'appli au premier plan, avec des préréglages en un clic.
- **Macros** : enregistrez clavier et souris, réordonnez les étapes, rejouez une fois, en boucle ou tant que la touche est tenue.
- **Gestes de souris** : boutons latéraux et molette du pouce des souris Logitech MX Master 3 et 3S.
- **Mini-outils** : presse-papiers avec historique, pipette de couleur, ancrage des fenêtres, notes, minuteur, calculatrice.
- **Six apparences** et plusieurs thèmes, en 15 langues.
- **Sur votre machine** : ni compte ni réseau nécessaires ; la synchronisation Kaona ID est facultative.

![Réglages : langue, apparences de la roue et thèmes](docs/screenshots/apparence.webp)

## Installer

Téléchargez la dernière version sur **[kaona.lucasmoreau.fr/kaona-wheel](https://kaona.lucasmoreau.fr/kaona-wheel)** (Windows, macOS, Ubuntu).

## Compiler depuis le code

```bash
git clone https://github.com/kaonaya-studio/kaona-wheel.git
cd kaona-wheel
npm ci
npm run dev
```

Il faut Node.js 22 ou plus. Le petit programme natif qui capte le raccourci se prépare tout seul : avec le
compilateur C# fourni par Windows, avec `swiftc` (Xcode) sur macOS, en Python sur Ubuntu.

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Lance l'appli en développement |
| `npm run check` | Tests (géométrie de la roue, profils, macros, programme natif) |
| `npm run build` | Construit l'appli |
| `npm run dist:win` | Installateur Windows |
| `npm run dist:mac` | Appli macOS (`.app` dans un `.zip`) |
| `npm run dist:deb` | Paquet Ubuntu (`.deb`) |

## Licence

[Functional Source License 1.1, Apache 2.0 Future License](LICENSE.md) (`FSL-1.1-ALv2`). Vous pouvez lire,
compiler, modifier et utiliser le code, chez vous comme au travail, mais pas pour en faire un produit
concurrent. Deux ans après sa sortie, chaque version passe sous Apache 2.0.

Le nom et le logo « Kaona » ne sont pas couverts par cette licence. Failles de sécurité :
[SECURITY.md](SECURITY.md).

---

## English

**Kaona Wheel** is a radial menu that opens under your pointer: hold a shortcut or a mouse button, aim, release.

- Two rings of up to 12 slices, fan-out sub-menus and arc sliders (volume, brightness, playback).
- A different wheel for each app, with one-click presets.
- A macro studio: record keyboard and mouse, reorder the steps, replay once, in a loop or while held.
- Logitech MX Master 3 / 3S side buttons and thumb wheel.
- Mini-tools: clipboard history, color picker, window snapping, notes, timer, calculator.
- Windows, macOS and Ubuntu. Works offline; Kaona ID sync is optional.

Download it from [kaona.lucasmoreau.fr/kaona-wheel](https://kaona.lucasmoreau.fr/kaona-wheel), or build it
with `npm ci && npm run dev` (Node.js 22+).

Licensed under the [Functional Source License 1.1, Apache 2.0 Future License](LICENSE.md): free to use,
modify and run, but not to build a competing product. Each release becomes Apache 2.0 two years after it
ships. The Kaona name and logo are not licensed.
