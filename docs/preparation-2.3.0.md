# Reprendre la préparation de caisse.bzh 2.3.0

## État du 21 décembre 2026

L’installateur Windows x64 non signé est réservé aux essais internes. Les téléchargements publics restent sur 2.1.0 à cette date. Aucun tag 2.3.0 n’est nécessaire pour préparer ou vérifier les paquets. Un tag `v*` lance la publication.

Le candidat interne a été empaqueté avec le moteur Windows PRISM du paquet 2.1.0 et les deux bibliothèques d’exécution Microsoft. Son empreinte SHA-256 est `dfcb85c9c06336b42a0824e1305502c4a1fe774b31b7553b3739029be6ccfaea`. Elle identifie uniquement cet essai. Les paquets publics nécessitent une nouvelle compilation des moteurs, la signature et de nouvelles sommes de contrôle.

Sous Windows 11 isolé, le scénario complet a rapproché 10 000 ventes distinctes sur trois caisses de formation (13 000 €), avec 99 reprises de panier. Un exercice séparé exécuté en parallèle a rapproché 5 000 commandes de salle (37 354 €) auprès d’un registre fictif. Il a refusé 5 000 modifications obsolètes et traversé trois arrêts forcés de l’hôte, trois partitions et une perte d’accusé. Le contrôle complémentaire a simulé 200 interruptions et 2 000 conflits sur 1 000 commandes. Les montants des deux exercices ne s’additionnent pas. Aucun accès marchand ni appareil physique n’a été utilisé.

Sur cette VM sans bibliothèques Visual C++ globales, le moteur de l’ancienne 2.1.0 seule échoue avec le code Windows `0xc0000135`. Le menu de mise à jour fonctionne encore. Depuis deux copies de test 2.1.0 et 2.2.0, le téléchargement interrompu à 1 Mio puis relancé a atteint l’état prêt à installer, avec l’empreinte SHA-512 attendue. L’installation directe de 2.3.0 avec ses bibliothèques Microsoft embarquées fonctionne sur cette même VM. La mise à niveau complète par le canal signé reste à valider.

## Refaire les vérifications

1. Repartir d’une copie propre du commit candidat. Consigner séparément la révision du dépôt de compilation PRISM utilisée. Vérifier les prérequis du [README](../README.md) et du [workflow](../.github/workflows/release.yml).
2. Installer les dépendances (`npm ci`) et compiler le moteur de la plateforme (`npm run build:aot`). Exécuter `npm run check:bext-runtime`, `npm test`, `npm run test:desktop` et, après `npm run build:web`, `npm run test:web`. Ne pas déployer la PWA de caisse pendant ces essais.
3. Vérifier le [service partagé](service-partage.md) avec trois profils fictifs et une tablette. Couper le relais, rouvrir le service, provoquer une élection, tester le refus sans majorité, retirer l’appareil et contrôler une transmission interrompue.
4. Dans une VM Windows jetable, installer le candidat. Vérifier la version, les trois polices, le redémarrage avec panier, l’afficheur, l’imprimante simulée, la boutique fictive et le masquage des champs sensibles pendant une assistance simulée. Utiliser uniquement des services en boucle locale. Exécuter depuis les sources correspondantes avec Node 22 et les dépendances installées.

```powershell
npm run test:shop -- "C:\dossier-de-test\resources" 10000 5000
```

Le chemin désigne le dossier installé contenant `aot`. Exiger la sortie zéro, les deux rapprochements, aucun brouillon manquant ou dupliqué, et les six incidents. Refaire une mise à jour en boucle locale depuis la version stable sur une copie de test. Interrompre le téléchargement puis contrôler la reprise et l’empreinte avant installation.

## Répétition sur une branche

Le workflow utilise la révision Bext fixée dans `BEXT_COMMIT`. Les installateurs restent sur les machines éphémères. Sur Windows, le test de charge démarre le moteur installé par NSIS. Sur Windows et Linux, `scripts/test-stable-upgrade.mjs` vérifie l’empreinte de la 2.1.0 téléchargée, utilise un profil de formation et redirige uniquement sa copie du flux vers la boucle locale. Il coupe le premier transfert complet après 1 Mio puis relance le téléchargement depuis le menu. Le test vérifie l’empreinte SHA-512 du fichier obtenu, utilise l’installation silencieuse du programme de mise à jour et rouvre la caisse sur le profil de test. Le thème sombre doit être conservé.

Sur Windows, contrôler la présence du résultat Authenticode du fichier téléchargé et des quatre exécutables contrôlés pendant l’installation. Une répétition sans éditeur configuré ne valide que le parcours technique. La 2.1.0 publique ne permet pas de déduire que le nouveau certificat est approuvé. Vérifier également l’identité inscrite dans le nouveau fichier `app-update.yml`.

## Avant toute publication

- Confirmer l’autorisation de mise en ligne. Vérifier que 2.3.0 est toujours le bon numéro et qu’aucun tag ou paquet correspondant n’existe. Remplacer les notes internes par les notes publiques pour les plateformes effectivement vérifiées. Inclure les changements pertinents depuis la dernière version publique et décrire la configuration nécessaire.
- Terminer la [signature Windows](signature-windows.md). Vérifier les noms de variables et secrets requis sans imprimer leurs valeurs. Garder la signature Windows, la notarisation Apple et les contrôles d’identité obligatoires.
- Ouvrir une PR pour les derniers changements. Vérifier tous les tests sur le commit approuvé et après fusion. Exécuter **Desktop releases** sur une branche avec `verification_only=true`, puis sur le même candidat avec `verification_only=false` pour la répétition complète avec notarisation. Contrôler les quatre plateformes, les signatures, horodatages, manifestes et bibliothèques. Refaire les essais Windows avec les nouveaux binaires. Un succès sur branche sans signature Windows ne valide pas cette étape.
- Une fois toutes les conditions réunies, suivre la section publication du README pour créer uniquement le tag correspondant au commit validé. Surveiller **Desktop releases** jusqu’à la publication atomique. Un échec exige un diagnostic avant reprise. Ne pas remplacer un fichier isolé dans une version publiée.
- Exécuter `node scripts/verify-windows-update.mjs --live` depuis la révision publiée. Vérifier `SHA256SUMS`, les liens et la version sur le [site](https://caisse.bzh/telecharger) et le [journal](https://caisse.bzh/nouveautes/application-de-bureau) après rafraîchissement. Vérifier l’installation et la mise à jour sur un profil jetable. Si une anomalie est confirmée, suspendre la diffusion, rétablir la dernière version stable compatible et préparer une version corrective. Ne jamais rejouer une transaction incertaine.
