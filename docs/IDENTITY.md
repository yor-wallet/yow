# DOOM | دوم — identité visuelle (novembre 2026)

Source : cahier des charges du propriétaire (« تعليمات تنفيذ متجر دوم DOoM »). Signature : **متجرك الإلكتروني للتقنية**.

## Logo
- Fichier maître : `brand-src/doom-logo-official.png` (marque « sac D » jaune, mot-symbole « DOoM », signature).
- Tous les fichiers de `public/brand` et `public/icons` sont produits par `npm run brand:icons` (recadrage et détourage uniquement, jamais redessiné ni recoloré).
- Surfaces claires : logo tel quel. Surfaces sombres : le même logo sur une plaque blanc cassé. Icône d'application : la marque « sac D » plein cadre sur son jaune.

## Couleurs (jetons dans `app/globals.css`)
| Rôle | Couleur | Jeton |
|---|---|---|
| Jaune principal (action principale, texte marine) | `#FEE225` | `yellow` |
| Jaune au survol / à l'appui | `#F5D41C` | `yellow-hover` |
| Marine (titres, prix, texte, icônes, anneau de focus) | `#0A1937` | `night`, `fg`, `accent`, `price`, `ring` |
| Fond du magasin | `#FDFAF6` | `bg` |
| Surface blanche (cartes, champs, fenêtres) | `#FFFFFF` | `surface` |
| Texte secondaire | `#475569` | `muted` |
| Bordure des champs | `#758097` | `border-strong` |
| Succès | `#137047` sur `#E7F6ED` | `success` |
| Alerte | `#805000` sur `#FFF3CB` | `amber` / `orange` |
| Erreur | `#B42318` sur `#FDECEA` | `error` |

Contraste marine sur jaune : 13,35:1. Les anciens noms d'utilitaires (`blue`, `cyan`, `orange`, `amber`) sont conservés et renvoient désormais aux rôles ci-dessus, pour que tous les écrans suivent la palette. Un thème sombre reste proposé au visiteur (surfaces marine, accent jaune).

## Typographie
- Arabe : **IBM Plex Sans Arabic** ; latin : **IBM Plex Sans**. WOFF2 auto-hébergés, graisses 400/500/600/700, `font-display: swap`, repli `Tahoma, Arial, sans-serif`.
- Titres et texte utilisent la même famille (la graisse porte la hiérarchie).

## Matières et mouvement — style Apple (demande du propriétaire, 21/11/2026)
- **Matières « verre »** (`app/globals.css`, section *Apple-style materials and motion*) : couches translucides, dépolies et saturées pour ce qui flotte au-dessus de la page, avec un filet de bord et un reflet fin en haut.
  - `material-bar` (en-tête PC et téléphone) : verre fin, le contenu défile visiblement dessous ;
  - `material` (barre d'onglets flottante du téléphone, menus, suggestions de recherche, notifications, barre d'achat de la fiche produit) ;
  - `material-thick` (fenêtres, feuilles du bas, tiroirs : formulaires et textes longs, quasi opaques pour rester lisibles).
  - Le jaune (#FEE225) reste la couleur d'action ; l'onglet actif est une pastille jaune qui glisse d'un onglet à l'autre.
- **Mouvement** : courbe iOS `cubic-bezier(.32,.72,0,1)` pour les entrées, feuilles et tiroirs ; **ressorts** calculés une fois par le navigateur (`linear()` échantillonné sur un ressort amorti) : `--spring-smooth` (sans rebond), `--spring-snappy` (≈ 0,5 %), `--spring-bouncy` (≈ 4,5 %, appui relâché, notifications). Appui : réduction rapide à 97 % tant que le doigt reste, retour en ressort au relâchement (`press`).
- **Performance** : uniquement `transform` et `opacity` (calculés par la carte graphique, pas de mise en page, aucun JavaScript par image) ; le flou n'est appliqué qu'aux petits éléments fixes (barres, menus, panneaux), jamais au voile plein écran derrière une fenêtre ni au pied de page.
- **Garde-fous** : appareils modestes (≤ 2 Go de mémoire ou ≤ 2 cœurs) et mode économie de données → surfaces pleines sans flou (`html[data-perf='lite']`, petit script dans `<head>`) ; idem si le système demande moins de transparence ou si le navigateur ne sait pas flouter ; `prefers-reduced-motion` neutralise toutes les durées.
- Durées : appui 90 ms, relâchement 520 ms (ressort), fondu de page 260 ms, menus 240 ms, feuilles et tiroirs 460 ms, fenêtres et notifications 460 ms (ressort).

## Reste à faire du cahier des charges
Isolation `<bdi>` : faite pour les noms de produits (`Ltr`) et les prix (`Price`). Reste : liste vérifiée de tous les boutons, mesures LCP / INP / CLS avant-après.
