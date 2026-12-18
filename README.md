# caisse.bzh — application de bureau

La version 2 exécute la caisse avec le moteur PRISM compilé dans Electron. La [version web](https://app.caisse.bzh/) utilise un Web Worker et partage le journal de reprise avec Electron. Chaque appareil conserve ses propres données.

## Encaisser pendant une coupure

1. Connectez la boutique et l’opérateur sur chaque poste. Ouvrez la barre d’état et vérifiez la date de validité de l’autorisation hors ligne et les moyens de paiement acceptés. En cas de refus, la caisse indique pourquoi. Les règles et les plafonds dépendent de la boutique.
2. En cas de coupure, encaissez normalement avec un moyen autorisé. Vérifiez séparément toute carte encaissée sur un terminal autonome. La caisse enregistre la vente sur le poste, puis émet un **ticket provisoire** portant un numéro commençant par `H-`. Gardez ce numéro.
3. Au retour de la connexion, les ventes sont transmises dans l’ordre avant les brouillons. Consultez la barre d’état pour voir le montant restant à transmettre et les derniers numéros définitifs. **Synchroniser** permet de relancer l’envoi. Une vente en attente de vérification doit être contrôlée par le responsable dans le journal.
4. Si un paiement en ligne a un résultat incertain, comparez le journal et le ticket du terminal avant de lever le blocage. Ne faites pas payer le client une deuxième fois. Une panne d’imprimante ne remet pas en cause une vente enregistrée.

Les remboursements et les clôtures nécessitent une connexion. Synchronisez les ventes avant de changer de service. Les sauvegardes, déplacements et annulations de tickets restent dans l’ordre. Un refus bloque les envois suivants. Vérifiez le ticket sur le serveur avant d’archiver un refus.

Gardez le profil de l’application et les données du navigateur jusqu’à la fin des vérifications. Effacer les données locales supprime aussi les ventes non transmises. Electron utilise le trousseau sécurisé du système et le navigateur utilise IndexedDB. La vente hors ligne nécessite un stockage sécurisé et une autorisation du serveur pour la boutique, le mode formation ou réel et l’opérateur actifs.

## Fonctions de la version classique 1.x

- **Impression des tickets et rapports Z** avec le pilote du poste. Ouvrez *Imprimante → Réglages d’impression* (Ctrl+Alt+P). Choisissez une imprimante pour l’envoi direct ou cochez *Confirmer avant d’imprimer*. Si l’imprimante disparaît, le dialogue système s’ouvre sans réutiliser son format ni son nombre de copies.
- Chaque imprimante conserve ses options de papier, longueur de page, marges, couleur, arrière-plans et 1 à 3 exemplaires. *Toujours demander* a ses propres réglages. Le bouton de réinitialisation conserve la confirmation. Le pilote peut ajuster les options selon le matériel.
- Le format *Automatique* conserve le comportement de la caisse. *Selon le pilote* utilise le papier configuré sur l’imprimante. Pour les rouleaux de 58 et 80 mm, la longueur de page fixe la pagination, sans commande de coupe. Les impressions ESC/POS directes gardent leurs propres réglages.
- **Enregistrer en PDF** exporte une démonstration sans imprimer. Le PDF utilise le format choisi ou 80 × 250 mm pour *Automatique* et *Selon le pilote*. Le modèle et le PDF ne reproduisent pas les marges matérielles.
- **Ticket de démonstration complet** (menu *Imprimante*, Ctrl+Maj+P). Le modèle de boutique fonctionne hors ligne avec quatre articles fictifs, une remise, deux taux de TVA, un règlement en espèces et la monnaie rendue. Il ne consulte aucun compte et ne crée aucune vente.
- **Étiquettes de prix** (Ctrl+Alt+L, menu *Imprimante*). Sélectionnez une imprimante indépendante des tickets, le noir et blanc et, si nécessaire, le papier du pilote. La confirmation est activée à chaque changement d’imprimante. Les réglages de connexion directe ZPL et TSPL sont accessibles depuis cet onglet.
- Gardez le format du magasin à l’ouverture du stock ou choisissez un rouleau de 40 × 30, 50 × 30, 57 × 32 ou 70 × 32 mm, ou une planche A4 de 24 ou 65 étiquettes. Le format et les quantités choisis dans le stock restent prioritaires. Le nombre d’exemplaires des tickets ne s’applique jamais aux étiquettes.
- **Essai hors ligne**. Imprimez une seule étiquette de prix avec code-barres EAN-13 ou une mire d’alignement, ou enregistrez le test en PDF. Sans format prédéfini, le test utilise 50 × 30 mm. Sur A4, seule la première position est utilisée. Imprimez à 100 % et mesurez le repère de 10 mm pour vérifier l’échelle. Le test ne modifie aucun article.
- **Réglages du poste** (Ctrl+,) dans *caisse.bzh* ou *Poste*. Les onglets *Mon poste*, *Impression*, *Étiquettes de prix*, *Périphériques* et *Raccourcis* restent accessibles hors ligne. Les modifications sont enregistrées automatiquement. Échap ou *Terminé* ferme les réglages sans recharger la caisse.
- Le menu *Affichage* regroupe le **mode kiosque** (Ctrl+Maj+K pour en sortir), le plein écran et le zoom. Le menu *Poste* conserve les commandes de démarrage, de veille et de notifications. F1 affiche les raccourcis clavier.
- **Page au démarrage** (Caisse, Cuisine, Tableau de bord). **Reprise automatique** sur la page en cours après un plantage, une coupure ou un blocage d'une minute ; journal local (`logs/caisse-bzh.log` dans le dossier de données) et informations de diagnostic copiables (menu *Aide*).
- **Terminal de paiement** dans *Aller à* (Ctrl+6). Renseignez l’adresse IP locale et le port Caisse-AP fournis par le mainteneur. La vérification ouvre la connexion sans envoyer de montant.
- **Configuration ESC/POS** dans *Imprimante* (Ctrl+Maj+I). Choisissez la file Windows et utilisez *Imprimer un test*. Ctrl+Maj+P imprime le test classique via le pilote.
- **Notifications de bureau** dans *Poste*. Activez-les pour suivre les coupures réseau, le stockage et la synchronisation. Un bouton envoie une notification de test.
- **Hors ligne**. Ouvrez la caisse en ligne une première fois et vérifiez que le poste est prêt pour les ventes hors ligne. Le démarrage sur Caisse reprend le dernier magasin préparé. Si une page comme les réglages est indisponible, choisissez *Revenir à la caisse* ou Ctrl+1 pour rouvrir le magasin préparé. *Réessayer maintenant* retente la page indisponible. Le journal signé reste sur le poste. La fermeture demande confirmation en cas de travail en attente.
- **Mises à jour**. Dans *caisse.bzh* ou *Aide*, choisissez *Rechercher des mises à jour…* pour vérifier la version installée et consulter le résultat. Cette commande laisse la caisse ouverte. L’installation manuelle ou de nuit exige un état récent de la caisse avec le service clôturé et les tickets synchronisés.
- La navigation est limitée à caisse.bzh et à son service de connexion. Les notifications du site nécessitent un accord sur le poste. Le micro et la géolocalisation restent désactivés.
- La page web détecte l'application via `window.caisseDesktop` et le suffixe `caisse-bzh-desktop/<version>` de l'user-agent.

Même modèle de publication que [benfavre/caviard](https://github.com/benfavre/caviard).

## Reprendre la publication

Le [suivi des publications et signatures](docs/publication-et-signatures.md), mis à jour le **3 octobre 2026**, rassemble l'état des comptes, les builds vérifiés, les fichiers locaux et les prochaines étapes pour Windows, macOS, Android et iOS. La prochaine étape est la validation du compte **Microsoft Store**, puis la création de l'application avec son identité définitive.

## Développer

Node 22 ou plus, Bun et le dépôt Bext avec l’adaptateur PRISM et le site de caisse. Définissez `BEXT_ROOT` vers ce dépôt. Installez les dépendances de l’adaptateur avec `bun install --frozen-lockfile` dans `tools/prism-native-adapter`. Le moteur doit être compilé pour le système et l’architecture de destination. L’adaptateur doit transmettre le total, les remises et les taux de TVA dans `offlineTicket` (Bext `a6acdf5def` ou version compatible).

Le [moteur hors ligne publié par caisse.bzh](https://caisse.bzh/islands/offline-kernel.js) est embarqué dans `electron/vendor/offline-kernel.js`. Sa somme SHA-256 est vérifiée dans `tests/offline-sales.test.mjs`. Pour le mettre à jour, vérifiez la révision publiée, remplacez le fichier généré intégralement, contrôlez la somme et relancez les tests de vente des deux applications. Pour reconstruire l’interface avec un moteur déjà validé, ajoutez `--worker-assets=/chemin/vers/la/version` après `npm run build:web --`. Ce répertoire doit se trouver en dehors de `web-dist`.

```sh
npm ci
npm run build:aot     # moteur natif du poste
npm test              # inclut les régressions du journal Electron et web
npm run test:desktop  # deux lancements hors ligne avec un ticket de formation
npm start             # démarre le moteur local
npm run build:web     # version web avec chargement direct du pont
npm run test:web      # encaissement, redémarrage hors ligne et envoi simulé dans Chromium
npm run build:web -- --relay-injects-bridge  # relais Bun de app.caisse.bzh
npm start -- --settings  # ouvre les réglages au lancement
npm start -- --printer-settings  # ouvre directement l’onglet Impression
npm start -- --label-settings  # ouvre les réglages et essais des étiquettes de prix
npm run pack        # application décompressée dans release/
npm run dist        # installateur pour l'OS courant
```

### Windows x64

L’installateur x64 est distribué directement sur [caisse.bzh](https://caisse.bzh/telecharger). Il conserve l’identité de l’application classique. Les versions classiques Windows consultent la dernière publication stable GitHub au démarrage puis toutes les quatre heures. Un installateur présent uniquement sur le site reste invisible pour ces postes.

Pour une publication Windows seule, préparez un brouillon GitHub avec le même installateur NSIS que sur le site, son fichier `.blockmap` et le `latest.yml` produit par cette compilation. Conservez les manifestes Linux et macOS de la dernière publication stable avec tous leurs fichiers. Vérifiez les tailles, les empreintes SHA-512 des manifestes et les SHA-256 des fichiers téléversés avant de rendre cette version publique et de la définir comme dernière version stable. Contrôlez ensuite `releases/latest/download/latest.yml` et le téléchargement sur la version précédente. Nitro, le Microsoft Store et Inklura Caisse ont des circuits distincts.

Exécutez `node scripts/verify-windows-update.mjs` après compilation, puis `node scripts/verify-windows-update.mjs --live` après publication. Comparez les deux empreintes SHA-256.

Pour construire sous Linux dans un répertoire de travail isolé, utilisez `node scripts/build-win-linux.cjs`. Le script utilise le lecteur NSIS intégré à electron-builder 26.15.3 et restaure le module local après la compilation. Comparez le SHA-256 du fichier publié avec celui de la compilation.

Si le script d’icônes hérite du paramètre `"type": "module"` d’un dossier parent du cache, utilisez un cache isolé avec `ELECTRON_BUILDER_CACHE="$(mktemp -d)" node scripts/build-win-linux.cjs`.

### Tester Windows et la reprise hors ligne

Dans une session graphique, `npm run test:desktop` démarre Electron deux fois sans accès HTTPS avec un profil temporaire. Le test ouvre un ticket de formation, vérifie son enregistrement et retrouve la ligne après redémarrage. Sous Linux sans affichage, utilisez `xvfb-run -a npm run test:desktop`.

Le workflow *Tests* exécute les tests Node sous Linux et Windows sans clé privée. Le workflow *Desktop releases* compile le moteur natif puis vérifie la reprise sous Windows, le manifeste NSIS et le fichier de mise à jour différentielle. L’installation, le lancement et la désinstallation s’exécutent uniquement sur la machine virtuelle éphémère de GitHub Actions.

Sur le web, vérifiez la présence d’un seul chargement de `web-bridge.js` dans le HTML servi. Attendez l’activation du service worker, créez un ticket de formation, coupez le réseau et rechargez la page. Vérifiez que le ticket reste ouvert. Le relais et les réponses métier sont exclus du cache du service worker.

Sur un poste de test équipé, vérifiez séparément le ticket physique avec Ctrl+Maj+P et la file Star TSP100 USB avec Ctrl+Maj+I. Pour Caisse-AP, utilisez le contrôle de connexion sans montant depuis Ctrl+6.

## Publier une version

1. `npm version patch --no-git-tag-version`, réécrire `RELEASE_NOTES.md` pour cette version, `npm test`.
2. Commit, push, puis `git tag vX.Y.Z && git push --tags`.
3. Le workflow *Desktop releases* construit Windows (NSIS), macOS (DMG/ZIP Intel + Apple Silicon) et Linux (AppImage) sur des runners natifs, puis publie la release avec les manifestes `latest*.yml` lus par les applications installées.

Les notes de la release (= `RELEASE_NOTES.md` au moment du tag) forment le **journal des modifications de l'application**, affiché sur [caisse.bzh/nouveautes/application-de-bureau](https://caisse.bzh/nouveautes/application-de-bureau) (lu depuis l'API GitHub, actualisé toutes les 10 min). Écrivez-les pour les utilisateurs : un titre `# caisse.bzh X.Y.Z`, puis une liste de ce qui change pour eux, en français simple, sans tiret cadratin. Le journal de la caisse elle-même (l'application web) est tenu à part, dans `sites/pos-inklura-prism/src/lib/changelog.ts` du dépôt bext.

Ne jamais publier un manifeste sans tous les fichiers qu'il référence. Aucun jeton ni certificat dans le dépôt.

### Vérifier les installateurs sans publier

Dans **Actions → Desktop releases**, sélectionner une branche et laisser **verification_only** désactivé pour vérifier les installateurs avec la notarisation Apple et Gatekeeper. Le lancement sur une branche conserve les artefacts dans Actions. Seuls les tags de version déclenchent une publication.

Pour un essai interne pendant une indisponibilité du service de notarisation, activer **verification_only** sur une branche. Les paquets Mac restent signés avec Developer ID. Les artefacts portant le suffixe `-internal` ne doivent pas être distribués. Ce mode est ignoré sur les tags.

## Signature

Les premières versions ne sont pas signées : Windows affiche SmartScreen au premier lancement, macOS a une signature ad hoc. **Les versions macOS non signées ne se mettent pas à jour seules** : elles signalent une nouvelle version et renvoient vers caisse.bzh/telecharger. Pour signer : secrets Actions `CSC_LINK` / `CSC_KEY_PASSWORD` (Developer ID), `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` pour la notarisation, `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` pour Windows.

À partir de 1.3.3, les publications par tag exigent les cinq identifiants macOS. Le workflow vérifie la signature Developer ID, l'équipe Apple, le ticket de notarisation et Gatekeeper avant de publier. `CSC_LINK` contient le PKCS12 encodé en base64 dans un secret Actions, jamais dans un fichier suivi par Git.

`npm ci` applique une correction ciblée à electron-builder 26.15.3 : le mot de passe du trousseau temporaire doit être utilisé pour `set-key-partition-list`, distinct du mot de passe PKCS12. Lors d'une mise à jour du packager, revoir `scripts/fix-macos-keychain.cjs`.

Sous Linux, gardez l'AppImage dans un dossier accessible en écriture pour les mises à jour.

## Microsoft Store

Pour l'état du dossier, les résultats des derniers essais et l'ordre des étapes restantes, consulter le [suivi Microsoft Store](docs/publication-et-signatures.md#reprendre-microsoft-store).

Le workflow manuel **Microsoft Store package** construit un AppX x64 pour Windows 10 (version 2004 ou plus) et Windows 11. Microsoft accepte ce format et signe les paquets après certification : aucun certificat commercial n'est nécessaire pour cette distribution. Les installateurs NSIS du site restent une distribution distincte. Le SDK Windows et son outil de manifeste `mt.exe` sont nécessaires : le paquet conserve les réglages Electron et déclare explicitement la mise à l'échelle Windows **PerMonitorV2**, vérifiée dans l'exécutable empaqueté.

Tant que le compte entreprise n'est pas validé, laisser **preparation** activé. Le paquet porte une identité provisoire, contient les icônes caisse.bzh et sert à valider la chaîne de construction ; il ne peut pas être soumis au Store. Les artefacts et le rapport de validation sont conservés 30 jours dans Actions et ne sont pas publiés dans les releases GitHub.

Après validation du compte, réserver le nom de l'application dans Partner Center, ouvrir **Gestion du produit > Identité de l'application**, puis copier exactement **Package/Identity/Name** et **Package/Identity/Publisher**. Relancer le workflow avec **preparation** désactivé et les champs **identity_name** et **publisher** renseignés. Le quatrième numéro de version reste `0`, comme l'exige le Store. En local sur Windows : `npm run dist:store` avec `STORE_IDENTITY_NAME` et `STORE_PUBLISHER`, ou `STORE_PREPARATION=true` pour préparer la construction.

L'édition Store utilise les mises à jour du Store ; elle ne contacte pas le flux de mises à jour NSIS et ne peut pas installer ces mises à jour. Le lancement automatique est désactivé dans cette première édition : l'API de registre utilisée par les installateurs classiques ne gère pas les tâches de démarrage des paquets Windows. Impression, mode kiosque et maintien de l'écran allumé restent disponibles.

Le workflow compile le moteur PRISM pour Windows avant les tests. Il compare les empreintes du moteur, du catalogue et des polices dans le paquet AppX avec celles des fichiers testés. Il lance deux fois la version Store décompressée pour vérifier la restauration du ticket hors ligne.

Le workflow vérifie le manifeste généré par MakeAppx, l'exécutable, les ressources et le contenu de l'application. Pour tenter un test d'installation sur le runner isolé, activer **test_install** sur une construction de préparation. Une copie reçoit un certificat temporaire, est installée et lancée, puis le paquet et le certificat sont retirés ; l'artefact non signé destiné au Store reste intact. **run_wack** tente aussi le **Windows App Certification Kit** si le kit et une session interactive sont disponibles. Un contrôle non exécuté est signalé comme tel dans le rapport. Le résultat global, les avertissements et les échecs facultatifs restent visibles ; un échec obligatoire fait échouer le workflow. Lire les résultats avant la soumission et vérifier le comportement sur Windows 10/11 : un runner Windows Server ne remplace pas la certification Microsoft ni les essais d'impression et de mise à l'échelle sur un poste réel.

Le brouillon français de la fiche Store est dans `build/store-listing.fr-FR.json`. Le menu **Aide > Essayer la démo** de l'édition Store donne accès à la démo partagée sans compte ; les instructions pour les testeurs sont déjà dans la fiche. Avant la soumission, il faut encore compléter la politique de confidentialité, les captures Windows et les déclarations dans Partner Center.

Références : [exigences des paquets Microsoft Store](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements), [détection des paquets Windows par Electron](https://www.electronjs.org/docs/latest/api/process#processwindowsstore-readonly).
