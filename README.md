# caisse.bzh — application de bureau

Application Electron de [caisse.bzh](https://caisse.bzh) (by Inklura) : une fenêtre sécurisée autour de la caisse en ligne, avec ce qu'un poste de caisse attend en plus du navigateur.

- **Impression silencieuse** des tickets et rapports Z sur l'imprimante choisie (menu *Imprimante*) ; sans choix, la boîte d'impression habituelle.
- **Ticket de démonstration complet** (menu *Imprimante*, Ctrl+Maj+P). Le modèle de boutique fonctionne hors ligne avec quatre articles fictifs, une remise, deux taux de TVA, un règlement en espèces et la monnaie rendue. Il ne consulte aucun compte et ne crée aucune vente.
- Menu *Poste* : **mode kiosque** (Ctrl+Maj+K pour en sortir), **lancement au démarrage** de l'ordinateur, **écran toujours allumé**, zoom retenu ; fenêtre retenue (et ramenée si l'écran a disparu). Raccourcis Caisse / Cuisine / Tableau de bord / Journal fiscal (Ctrl+1…4).
- **Page au démarrage** (Caisse, Cuisine, Tableau de bord). **Reprise automatique** sur la page en cours après un plantage, une coupure ou un blocage d'une minute ; journal local (`logs/caisse-bzh.log` dans le dossier de données) et informations de diagnostic copiables (menu *Aide*).
- **Terminal de paiement** dans *Aller à* (Ctrl+6). Renseignez l’adresse IP locale et le port Caisse-AP fournis par le mainteneur. La vérification ouvre la connexion sans envoyer de montant.
- **Configuration ESC/POS** dans *Imprimante* (Ctrl+Maj+I). Choisissez la file Windows et utilisez *Imprimer un test*. Ctrl+Maj+P imprime le test classique via le pilote.
- **Notifications de bureau** dans *Poste*. Activez-les pour suivre les coupures réseau, le stockage et la synchronisation. Un bouton envoie une notification de test.
- **Hors ligne**. Ouvrez la caisse en ligne une première fois et vérifiez que le poste est prêt pour les ventes hors ligne. Le démarrage sur Caisse reprend le dernier magasin préparé. Le journal signé reste sur le poste. La fermeture demande confirmation en cas de travail en attente.
- **Mises à jour**. Dans *caisse.bzh* ou *Aide*, choisissez *Rechercher des mises à jour…* pour vérifier la version installée et consulter le résultat. Cette commande laisse la caisse ouverte. L’installation manuelle ou de nuit exige un état récent de la caisse avec le service clôturé et les tickets synchronisés.
- La navigation est limitée à caisse.bzh et à son service de connexion. Les notifications du site nécessitent un accord sur le poste. Le micro et la géolocalisation restent désactivés.
- La page web détecte l'application via `window.caisseDesktop` et le suffixe `caisse-bzh-desktop/<version>` de l'user-agent.

Même modèle de publication que [benfavre/caviard](https://github.com/benfavre/caviard).

## Reprendre la publication

Le [suivi des publications et signatures](docs/publication-et-signatures.md), mis à jour le **3 octobre 2026**, rassemble l'état des comptes, les builds vérifiés, les fichiers locaux et les prochaines étapes pour Windows, macOS, Android et iOS. La prochaine étape est la validation du compte **Microsoft Store**, puis la création de l'application avec son identité définitive.

## Développer

Node 22 ou plus.

```sh
npm ci
npm test            # sécurité des URL, réglages d'impression, mises à jour
node_modules/.bin/electron tests/demo-ticket-smoke.mjs  # Vérification du ticket 58 et 72 mm sans impression
npm start           # lance l'application (charge https://caisse.bzh)
npm run pack        # application décompressée dans release/
npm run dist        # installateur pour l'OS courant
```

### Windows 1.6.3

L’installateur x64 est distribué directement sur [caisse.bzh](https://caisse.bzh/telecharger). Il conserve l’identité de l’application classique. Les versions classiques Windows consultent la dernière publication stable GitHub au démarrage puis toutes les quatre heures. Un installateur présent uniquement sur le site reste invisible pour ces postes.

Pour une publication Windows seule, préparez un brouillon GitHub avec le même installateur NSIS que sur le site, son fichier `.blockmap` et le `latest.yml` produit par cette compilation. Conservez les manifestes Linux et macOS de la dernière publication stable avec tous leurs fichiers. Vérifiez les tailles, les empreintes SHA-512 des manifestes et les SHA-256 des fichiers téléversés avant de rendre cette version publique et de la définir comme dernière version stable. Contrôlez ensuite `releases/latest/download/latest.yml` et le téléchargement sur la version précédente. Nitro, le Microsoft Store et Inklura Caisse ont des circuits distincts.

Exécutez `node scripts/verify-windows-update.mjs` après compilation, puis `node scripts/verify-windows-update.mjs --live` après publication. Comparez les deux empreintes SHA-256.

Pour construire sous Linux dans un répertoire de travail isolé, utilisez `node scripts/build-win-linux.cjs`. Le script utilise le lecteur NSIS intégré à electron-builder 26.15.3 et restaure le module local après la compilation. Comparez le SHA-256 du fichier publié avec celui de la compilation.

Pour vérifier les menus et le redémarrage hors ligne dans une session graphique, fournissez le service worker du site et le même profil temporaire aux deux lancements.

```sh
export SMOKE_PROFILE="$(mktemp -d)"
export SMOKE_WORKER="$HOME/bext/sites/pos-inklura-prism/public/sw.js"
node_modules/.bin/electron tests/workstation-smoke.mjs
node_modules/.bin/electron tests/workstation-smoke.mjs --restart
```

## Publier une version

1. `npm version patch --no-git-tag-version`, réécrire `RELEASE_NOTES.md` pour cette version, `npm test`.
2. Commit, push, puis `git tag vX.Y.Z && git push --tags`.
3. Le workflow *Desktop releases* construit Windows (NSIS), macOS (DMG/ZIP Intel + Apple Silicon) et Linux (AppImage) sur des runners natifs, puis publie la release avec les manifestes `latest*.yml` lus par les applications installées.

Les notes de la release (= `RELEASE_NOTES.md` au moment du tag) forment le **journal des modifications de l'application**, affiché sur [caisse.bzh/nouveautes/application-de-bureau](https://caisse.bzh/nouveautes/application-de-bureau) (lu depuis l'API GitHub, actualisé toutes les 10 min). Écrivez-les pour les utilisateurs : un titre `# caisse.bzh X.Y.Z`, puis une liste de ce qui change pour eux, en français simple, sans tiret cadratin. Le journal de la caisse elle-même (l'application web) est tenu à part, dans `sites/pos-inklura-prism/src/lib/changelog.ts` du dépôt bext.

Ne jamais publier un manifeste sans tous les fichiers qu'il référence. Aucun jeton ni certificat dans le dépôt.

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

Le workflow vérifie le manifeste généré par MakeAppx, l'exécutable, les ressources et le contenu de l'application. Pour tenter un test d'installation sur le runner isolé, activer **test_install** sur une construction de préparation. Une copie reçoit un certificat temporaire, est installée et lancée, puis le paquet et le certificat sont retirés ; l'artefact non signé destiné au Store reste intact. **run_wack** tente aussi le **Windows App Certification Kit** si le kit et une session interactive sont disponibles. Un contrôle non exécuté est signalé comme tel dans le rapport. Le résultat global, les avertissements et les échecs facultatifs restent visibles ; un échec obligatoire fait échouer le workflow. Lire les résultats avant la soumission et vérifier le comportement sur Windows 10/11 : un runner Windows Server ne remplace pas la certification Microsoft ni les essais d'impression et de mise à l'échelle sur un poste réel.

Le brouillon français de la fiche Store est dans `build/store-listing.fr-FR.json`. Le menu **Aide > Essayer la démo** de l'édition Store donne accès à la démo partagée sans compte ; les instructions pour les testeurs sont déjà dans la fiche. Avant la soumission, il faut encore compléter la politique de confidentialité, les captures Windows et les déclarations dans Partner Center.

Références : [exigences des paquets Microsoft Store](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements), [détection des paquets Windows par Electron](https://www.electronjs.org/docs/latest/api/process#processwindowsstore-readonly).
