# MarkText pour Paseo

Un plugin [Paseo](https://paseo.sh) qui ouvre les fichiers Markdown dans l'onglet fichier avec
l'éditeur WYSIWYG de [MarkText](https://github.com/marktext/marktext) : le document est rendu
pendant la frappe, et la syntaxe Markdown réapparaît autour du curseur, comme dans MarkText.

- **Édition WYSIWYG** : titres, listes et listes de tâches, tableaux (barre d'outils, glisser des
  lignes et colonnes), blocs de code colorés, citations, notes de bas de page, front matter YAML,
  maths KaTeX, barre de mise en forme sur la sélection, menu d'insertion rapide (`/` en début de
  paragraphe).
- **Images locales** : les images du dépôt s'affichent (chemins relatifs au document ou
  absolus, y compris dans les blocs HTML). Une image collée, glissée ou choisie avec l'outil
  image est enregistrée dans `assets/` à côté du document, et le Markdown la référence par son
  chemin relatif.
- **Sauvegarde automatique** 800 ms après la dernière frappe, ou tout de suite avec
  ⌘S / Ctrl+S. Si un agent modifie le fichier pendant que vous l'éditez, un bandeau propose
  **Reload** (reprendre la version du disque) ou **Keep mine** (garder la vôtre). Sans
  modification de votre part, le document suit le disque en direct.

Nécessite **Paseo 0.20 ou plus récent**. Fonctionne dans l'app de bureau et l'app web. Sur iOS et
Android, le plugin n'enregistre aucun panneau : le panneau Markdown de Paseo ouvre ces fichiers.

## Installation

Activez les plugins de confiance sur le daemon, puis :

```sh
paseo plugin add git:jmny/paseo-marktext
```

Aucune étape de build ni npm n'est nécessaire sur le daemon : l'éditeur est déjà compilé dans le
dépôt. Ouvrez un `.md` depuis Files ; la première fois, Paseo demande avec quel panneau l'ouvrir :
choisissez **MarkText**.

## À savoir

- **Reformatage** : comme MarkText, l'éditeur réécrit le Markdown à sa façon (alignement des
  tableaux, marqueurs de liste, lignes vides). Un fichier ouvert sans être modifié n'est jamais
  réécrit ; à la première modification, tout le document est enregistré dans ce format.
- **Diagrammes** : Mermaid, Vega et PlantUML ne sont pas inclus (ils représentent l'essentiel du
  poids de l'éditeur) ; leurs blocs restent éditables comme du code.
- **Liens** : les liens `http(s)` et `mailto:` s'ouvrent dans le navigateur. Les liens vers
  d'autres fichiers du dépôt ne s'ouvrent pas depuis l'éditeur.
- **Images** : seules les images situées dans le workspace (ou dans le dossier du document s'il
  est hors workspace) sont affichées, liens symboliques résolus. Taille maximale 16 Mo.

## Fonctionnement

- **L'éditeur tourne dans une iframe isolée** (`sandbox="allow-scripts"`, sans
  `allow-same-origin`). La feuille de style de Muya cible des sélecteurs globaux (`body`…) et le
  document rendu vient du fichier : ni l'un ni l'autre ne peut atteindre la page de Paseo. Tout
  passe par `postMessage` (`shared/protocol.ts`) : le panneau (`client/web/frame.ts`) lit les
  images, enregistre celles qui sont collées, ouvre les liens et rejoue dans Paseo les raccourcis
  que l'éditeur n'utilise pas.
- **L'éditeur est servi par le daemon.** Paseo charge le code client des plugins dans toutes ses
  apps, mobiles comprises, et n'offre pas d'URL pour les fichiers d'un plugin. Muya (environ
  1,3 Mo compressé) est donc compilé par `scripts/build-runtime.mjs` dans
  `server/runtime-assets.ts` ; le panneau le demande à l'ouverture du premier onglet et le garde
  pour la session. Le code client du plugin fait 14 Ko.
- **Muya est légèrement modifié à la compilation** pour charger les images via le daemon (le
  frame ne peut pas lire `file://`) et pour laisser les diagrammes de côté. Chaque modification
  vérifie qu'elle s'applique exactement une fois, pour qu'une nouvelle version de Muya fasse
  échouer la compilation plutôt que perdre une modification en silence.
- **Fichiers** : lecture, écriture et détection des conflits passent par l'API fichier de Paseo
  (`file.readText`, `file.writeText`, `file.watch`).

## Développement

```sh
npm install
npm run build:runtime   # après une modification de runtime/ ou de la version de @muyajs/core
npm run typecheck
npm run check           # compile avec le compilateur de Paseo et teste les deux paquets
paseo plugin install "$PWD"
paseo plugin reload marktext
```

`runtime/` est le code de l'iframe (Muya et ses greffons) ; `client/` le panneau Paseo ;
`server/` le code du daemon (servir l'éditeur, lire et enregistrer les images) ; `shared/` les
contrats entre eux.

## Licence

MIT. L'éditeur embarqué est Muya, de MarkText (MIT) ; voir
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
