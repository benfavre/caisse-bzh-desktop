# caisse.bzh : application de bureau et caisse web (`app.caisse.bzh`)

La version 2 exécute la caisse avec le moteur **PRISM Native AOT** compilé dans Electron (Windows, macOS, Linux) et dans un **Web Worker** sur [app.caisse.bzh](https://app.caisse.bzh/). Les deux partagent le même code métier, les mêmes écrans back-office, le même pont API restreint et le même journal chiffré de reprise hors ligne. Chaque poste conserve ses propres données locales.

## Les quatre surfaces caisse.bzh

| Surface | Moteur | Stockage local | Distribution |
| --- | --- | --- | --- |
| **[caisse.bzh/app](https://caisse.bzh/app)** | Console web PRISM SSR + îlots | Session navigateur | Déploiement continu serveur |
| **[app.caisse.bzh](https://app.caisse.bzh/)** | PRISM Browser Web Worker (`export-web-app`) | IndexedDB + WebCrypto P-256 | Relais Bun sans état (`scripts/deploy-web-app.sh`) |
| **Application de bureau (`2.3.x`)** | Electron + worker AOT compilé (Perry `0.5.1665` ou Bun `1.5` AOT) | Trousseau système + journal signé P-256 | GitHub Releases (NSIS, DMG/ZIP, AppImage) + Microsoft Store |
| **Android (`bzh.caisse.android`)** | PRISM full-AOT (ARM64 JNI `.so`) | Keystore matériel + SQLite WAL signé | Google Play / [caisse.bzh/telecharger/android](https://caisse.bzh/telecharger/android) |

## Rejoindre la boutique de son équipe sur ordinateur

1. Ouvrez le lien de caisse fourni par votre équipe dans le navigateur. Utilisez l’adresse indiquée sur votre fiche d’équipe et validez votre adresse si un message vous le demande.
2. Sur l’application de bureau, choisissez **Connexion caisse.bzh → Lien boutique**. Collez le lien de la forme `https://caisse.bzh/app/s/…/pos`, puis choisissez **Utiliser le lien**.
3. Connectez-vous avec votre compte personnel par mot de passe, code SMS ou téléphone. Vérifiez le nom de la boutique au-dessus du catalogue avant d’encaisser.

Le lien désigne la boutique. La caisse contrôle vos droits à la connexion et conserve votre rôle existant. Aucun accès à Manage n’est ajouté. Pour revenir au choix habituel avant de vous connecter, cliquez sur la boutique sélectionnée puis sur **Retirer**. Sur un poste partagé, déconnectez-vous en fin de service.

## Se connecter avec son téléphone

1. Sur le poste, ouvrez **Connexion caisse.bzh → Téléphone**.
2. Scannez le QR code avec votre téléphone. Vous pouvez aussi ouvrir [caisse.bzh/auth/appareil](https://caisse.bzh/auth/appareil) et saisir le code du poste.
3. Sur votre téléphone, connectez-vous si nécessaire. Vérifiez le compte, le poste et le code affiché, puis touchez **Autoriser cette caisse**. La boutique s’ouvre automatiquement sur le poste.

Le code expire au bout de dix minutes. En cas de refus ou d’interruption, demandez un nouveau code depuis le poste. Pour abandonner, choisissez **Annuler**.

## Service partagé en préversion

Ouvrez **Poste → Service partagé…** pour suivre des tickets, des tables et la préparation depuis plusieurs écrans. Sur un second poste, utilisez **Poste → Rejoindre un service…** et l’invitation Wi-Fi du poste principal. Sur tablette, scannez le QR web et faites valider le rôle en caisse. Prévoyez une adresse HTTPS de confiance. La reprise automatique exige trois caisses préconfigurées, dont au moins deux joignables. La commande `npm run demo:service` ouvre une caisse et une tablette de formation sur le même ordinateur. Consultez le [guide du service partagé](docs/service-partage.md) pour configurer le Wi-Fi et l’accès distant en HTTPS, puis tester une coupure internet.

## Encaisser pendant une coupure

1. Connectez la boutique et l’opérateur sur chaque poste. Ouvrez la barre d’état et vérifiez la date de validité de l’autorisation hors ligne et les moyens de paiement acceptés. En cas de refus, la caisse indique pourquoi. Les règles et les plafonds dépendent de la boutique.
2. En cas de coupure, encaissez normalement avec un moyen autorisé. Vérifiez séparément toute carte encaissée sur un terminal autonome. La caisse enregistre la vente sur le poste, puis émet un **ticket provisoire** portant un numéro commençant par `H-`. Gardez ce numéro.
3. Au retour de la connexion, les ventes sont transmises dans l’ordre avant les brouillons. Consultez la barre d’état pour voir le montant restant à transmettre et les derniers numéros définitifs. **Synchroniser** permet de relancer l’envoi. Une vente en attente de vérification doit être contrôlée par le responsable dans le journal.
4. Si un paiement en ligne a un résultat incertain, comparez le journal et le ticket du terminal avant de lever le blocage. Ne faites pas payer le client une deuxième fois. Une panne d’imprimante ne remet pas en cause une vente enregistrée.

Les remboursements et les clôtures nécessitent une connexion. Synchronisez les ventes avant de changer de service. Les sauvegardes, déplacements et annulations de tickets restent dans l’ordre. Un refus bloque les envois suivants. Vérifiez le ticket sur le serveur avant d’archiver un refus.

Gardez le profil de l’application et les données du navigateur jusqu’à la fin des vérifications. Effacer les données locales supprime aussi les ventes non transmises. Electron utilise le trousseau sécurisé du système et le navigateur utilise IndexedDB. La vente hors ligne nécessite un stockage sécurisé et une autorisation du serveur pour la boutique, le mode formation ou réel et l’opérateur actifs.

## Matériel, impression et poste dédié

- **Impression des tickets et rapports Z** avec le pilote du poste (*Imprimante -> Réglages d’impression*, `Ctrl+Alt+P`). Choisissez une imprimante pour l’envoi direct ou cochez *Confirmer avant d’imprimer*. Si l’imprimante disparaît, le dialogue système s’ouvre sans réutiliser son format ni son nombre de copies.
- **Options par imprimante** : papier, longueur de page (rouleaux 58 et 80 mm), marges, couleur, arrière-plans et 1 à 3 exemplaires. *Enregistrer en PDF* exporte un aperçu sans imprimer (80 x 250 mm par défaut).
- **Ticket de démonstration hors ligne** (*Imprimante*, `Ctrl+Maj+P`) : quatre articles fictifs, remise, deux taux de TVA, espèces et monnaie rendue, sans compte ni vente enregistrée.
- **Étiquettes de prix et zones d’inventaire** (*Imprimante*, `Ctrl+Alt+L`) : imprimante dédiée indépendante des tickets, rouleaux `40x30`, `50x30`, `57x32`, `70x32` mm ou planches A4 (24 ou 65 étiquettes), connexion directe ZPL/TSPL (Zebra) et essai hors ligne EAN-13 ou mire d’alignement 10 mm.
- **Configuration ESC/POS** (*Imprimante*, `Ctrl+Maj+I`) : sélection directe de la file USB/réseau et impression de test.
- **Terminal de paiement (Caisse-AP / Concert)** (*Aller à*, `Ctrl+6`) : adresse IPv4 privée locale, port TCP et numéro de caisse fournis par le mainteneur, avec test de liaison sans montant.
- **Réglages du poste** (`Ctrl+,`) : *Mon poste*, *Impression*, *Étiquettes de prix*, *Périphériques* et *Raccourcis*, accessibles hors ligne.
- **Poste dédié et kiosque** : menu *Affichage* (mode kiosque `Ctrl+Maj+K`, plein écran, zoom persistant), page au démarrage (Caisse, Cuisine, Tableau de bord), lancement à l’ouverture de session, maintien de l’écran allumé, notifications de bureau, reprise automatique après incident et diagnostic copiable (*Aide*, `logs/caisse-bzh.log`).
- **Mises à jour sûres** : vérification au démarrage puis toutes les 4 heures. L’installation manuelle ou de nuit (3 h - 5 h après 30 min d’inactivité) exige un état sain (service clôturé, aucun ticket en attente ni paiement incertain).
- **Sécurité de navigation** : origine strictement limitée à `caisse.bzh` et à son service d’authentification. La page web détecte l’application via `window.caisseDesktop` et `caisse-bzh-desktop/<version>`.

## Architecture et configuration unifiée

Ce dépôt s’appuie directement sur le manifeste partagé [`sites/pos-inklura-prism/prism.publish.json`](https://github.com/benfavre/bext) du monorepo `benfavre/bext` :

- **`scripts/build-aot.mjs`** compile le worker natif Electron via `tools/prism-native-adapter/server/prism/go/cli.ts export-desktop-aot` (Perry `0.5.1665` par défaut, ou Bun `1.5` AOT avec `--compiler=bun-aot` et `--runtime-mode=standalone|shared`).
- **`scripts/build-web.mjs`** délègue l’export du Web Worker (`prism-web-worker.js`, `caisse.json`, polices) à `cli.ts export-web-app`, assemble `web-bridge.js` et vérifie les sommes SHA-256 dans `web-dist/manifest.json`.
- **`web/web-serve.ts`** sert `web-dist/` sur `https://app.caisse.bzh/` sans état serveur (relais HTTPS strict vers `https://caisse.bzh`, limitation de débit par IP, aucun stockage utilisateur côté serveur).
- **`scripts/deploy-web-app.sh`** déploie `web-dist/` et `web/web-serve.ts` sur `activ-2` (mode `--dry-run` par défaut ; `--apply` crée une sauvegarde horodatée, redémarre `caisse-app.service`, vérifie les codes HTTP 200 et effectue un retour arrière automatique en cas d’échec).

## Développer

Prérequis : Node 22+, Bun 1.5+, et le dépôt `benfavre/bext` (pointé par `BEXT_ROOT` ou `BEXT_DIR`, par exemple `../bext-publish-infra` ou `../bext`). Installez les dépendances de l’adaptateur avec `bun install --frozen-lockfile` dans `tools/prism-native-adapter`.

Le [moteur hors ligne publié par caisse.bzh](https://caisse.bzh/islands/offline-kernel.js) est embarqué dans `electron/vendor/offline-kernel.js`. Son empreinte SHA-256 est vérifiée dans `tests/offline-sales.test.mjs`.

```sh
npm ci

# Compiler le worker natif Electron (Perry par défaut, ou Bun 1.5 AOT)
npm run build:aot
npm run build:aot -- --compiler=bun-aot --runtime-mode=standalone

# Tests unitaires, pont API, journal chiffré Electron & PWA, signatures Windows
npm test
npm run test:desktop              # deux lancements hors ligne (xvfb-run -a sous Linux headless)
npm run test:shop                 # 10 000 ventes et 5 000 commandes avec pannes de caisses simulées
npm run test:soak                 # 500 ventes de formation et 5 reprises avec un panier en cours
npm run test:soak -- /chemin/vers/resources  # même scénario avec le moteur du poste installé

# Lancer l'application Electron en local
npm start
npm start -- --settings           # ouvre les réglages au lancement
npm start -- --printer-settings   # ouvre directement l'onglet Impression
npm start -- --label-settings     # ouvre les réglages d'étiquettes de prix

# Construire et tester app.caisse.bzh (PRISM Browser Web Worker)
npm run build:web
npm run test:web                  # encaissement, redémarrage hors ligne et synchro Chromium
npm run build:web -- --relay-injects-bridge   # bundle pour le relais Bun de app.caisse.bzh

# Déployer app.caisse.bzh (dry-run par défaut, --apply pour publier avec rollback auto)
bash scripts/deploy-web-app.sh
bash scripts/deploy-web-app.sh --apply

# Empaqueter pour l'OS courant
npm run pack                      # dossier décompressé dans release/
npm run dist                      # installateur natif (NSIS / DMG / AppImage)
```

Pour reconstruire l’interface web avec un moteur déjà validé, passez `--worker-assets=/chemin/vers/la/version` après `npm run build:web --` (en dehors de `web-dist`).

### Vérification pré-lancement des 4 surfaces

Depuis `benfavre/bext`, lancez la porte de contrôle unifiée couvrant `caisse.bzh/app`, `app.caisse.bzh`, Electron et Android :

```sh
bun run tools/prism-native-adapter/scripts/caisse-launch-check.ts \
  --site sites/pos-inklura-prism \
  --live \
  --desktop-repo ../caisse-bzh-desktop
```

### Windows x64 et vérification des mises à jour

L’installateur x64 est distribué sur [caisse.bzh/telecharger](https://caisse.bzh/telecharger) et via GitHub Releases (`latest.yml`). Les postes installés vérifient la dernière release stable au démarrage puis toutes les quatre heures.

```sh
node scripts/verify-windows-update.mjs          # vérifie release/ après build
node scripts/verify-windows-update.mjs --live   # vérifie GitHub Releases après publication
```

Le paquet Windows embarque les bibliothèques Microsoft `vcruntime140.dll` et `vcruntime140_1.dll` à côté de `prism-worker.exe`. Sur Windows, le build recherche les redistribuables x64 fournis par Visual Studio avec les outils C++. Pour indiquer leur emplacement ou construire depuis Linux, définissez `WINDOWS_CRT_DIR` sur le répertoire contenant les deux DLL x64 signées par Microsoft.

```sh
WINDOWS_CRT_DIR=/chemin/vers/Microsoft.VC143.CRT \
  ELECTRON_BUILDER_CACHE="$(mktemp -d)" node scripts/build-win-linux.cjs
```

## Publier une version

La [fiche de reprise 2.3.0](docs/preparation-2.3.0.md) distingue les essais internes et les étapes de publication restantes.

1. Mettre à jour `version` dans `package.json` (`npm version patch --no-git-tag-version`) et rédiger `RELEASE_NOTES.md` en français simple (un titre `# caisse.bzh X.Y.Z ...` puis la liste des changements pour les utilisateurs, sans tiret cadratin).
2. Exécuter `npm test`, ouvrir une PR et fusionner sur `main`.
3. Créer et pousser le tag : `git tag -a vX.Y.Z -m "caisse.bzh desktop vX.Y.Z" && git push origin vX.Y.Z`.
4. Le workflow **Desktop releases** (`.github/workflows/release.yml`) utilise la révision de `benfavre/bext` fixée par `BEXT_COMMIT`, compile les workers Perry AOT sur runners natifs (Linux x64, Windows x64, macOS arm64, macOS x64), exécute les tests de reprise hors ligne et de signatures, fusionne les manifestes macOS, calcule `SHA256SUMS` et publie la release de manière atomique.

`RELEASE_NOTES.md` au moment du tag alimente automatiquement [caisse.bzh/nouveautes/application-de-bureau](https://caisse.bzh/nouveautes/application-de-bureau) (lu depuis l’API GitHub, rafraîchi toutes les 10 minutes). Le journal de la caisse web est tenu dans `sites/pos-inklura-prism/src/lib/changelog.ts` du dépôt `benfavre/bext`.

### Vérifier les installateurs sans publier

Dans **Actions -> Desktop releases**, lancez le workflow sur une branche (seuls les tags `v*` publient une release). Activez d’abord `verification_only` pour vérifier la signature Developer ID sans soumission Apple. Relancez ensuite sur le même commit avec cette option désactivée pour vérifier la notarisation. Sur branche, seuls les journaux de contrôle et les empreintes sont conservés. Les installateurs restent sur les machines de test éphémères. Vérifiez le résultat Authenticode séparément avant de préparer le tag.

## Signature des binaires

- **macOS (obligatoire sur les tags) :** Developer ID + notarisation Apple + contrôle Gatekeeper via les secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`. `npm ci` applique `scripts/fix-macos-keychain.cjs` pour le trousseau temporaire d’electron-builder.
- **Windows (obligatoire sur les tags)** — Renseignez `WINDOWS_SIGNING_PUBLISHER` avec le sujet complet du certificat. Pour Azure, définissez `WINDOWS_SIGNING_PROFILE` et les secrets `WINDOWS_AZURE_TENANT_ID`, `WINDOWS_AZURE_CLIENT_ID`, `WINDOWS_AZURE_CLIENT_SECRET`. Pour un certificat Authenticode PFX, utilisez uniquement les secrets `WIN_CSC_LINK` et `WIN_CSC_KEY_PASSWORD` avec le même champ éditeur. Le workflow vérifie les signatures de l’installateur, de l’application, du worker PRISM, du désinstalleur et des DLL Microsoft avant publication. Réservez les builds non signés aux essais internes.
- **Linux :** conservez l’AppImage dans un dossier accessible en écriture pour permettre les mises à jour automatiques.

Le suivi complet des comptes, signatures et certificats est maintenu dans [docs/publication-et-signatures.md](docs/publication-et-signatures.md).

## Microsoft Store

Le workflow manuel **Microsoft Store package** (`.github/workflows/store.yml`) construit un paquet AppX x64 pour Windows 10 (2004+) et Windows 11 avec mise à l’échelle `PerMonitorV2`, compilation du worker PRISM Windows, vérification des empreintes SHA-256 et essai de reprise hors ligne.

- Laissez `preparation` activé tant que l’identité définitive Partner Center n’est pas renseignée (`identity_name` et `publisher`).
- L’édition Store utilise les mises à jour du Store (jamais le flux NSIS) et désactive le lancement automatique par registre.
- La fiche Store française est dans `build/store-listing.fr-FR.json` et le suivi détaillé dans [docs/publication-et-signatures.md#reprendre-microsoft-store](docs/publication-et-signatures.md#reprendre-microsoft-store).
