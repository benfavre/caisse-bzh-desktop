# Service partagé dans caisse.bzh 2.2.0

## Ouvrir la salle

1. Sur le poste principal, ouvrez **Poste → Service partagé…**. En démonstration, la carte et les huit tables sont fictives. En formation, vérifiez la boutique et la journée avant toute saisie.
2. Choisissez **Wi-Fi et appareils** et activez uniquement l’interface privée du commerce. Vérifiez le réseau choisi, surtout si le poste dispose aussi d’une connexion VPN. Sans activation ni configuration HTTPS, la salle reste limitée à cet ordinateur.
3. Indiquez un nom de poste ou d’opérateur, choisissez un rôle et cliquez sur **Créer une invitation**. L’invitation expire après deux minutes, fonctionne une seule fois et remplace la précédente. Le nom est un libellé de poste. Il ne valide pas l’identité de l’employé.
4. Sur le second poste équipé de l’application, ouvrez **Poste → Rejoindre un service…**. Scannez le QR avec la caméra ou collez l’invitation complète. Vous pouvez aussi sélectionner la caisse détectée, comparer son empreinte avec celle affichée sur la caisse principale puis saisir le code à douze caractères. Après huit essais refusés, recréez une invitation.
5. Contrôlez les appareils connectés et leur dernière activité dans **Wi-Fi et appareils**. **Retirer** révoque un appareil. **Déconnecter tous les appareils** invalide aussi l’invitation en attente. Fermer le service coupe le partage. Pour reprendre, rouvrez la salle et réassociez les appareils.

La découverte utilise UDP 41762 sur le réseau local. Le poste principal crée un certificat temporaire et écoute sur un port TCP dynamique de l’interface choisie. L’application secondaire vérifie le certificat de cette salle. Gardez le QR et le code confidentiels. Si le réseau bloque la découverte, essayez le QR. La connexion directe entre les appareils doit rester autorisée sur le réseau privé.

## Rôles et service

| Rôle | Actions |
| --- | --- |
| Service | Ouvrir une table ou une commande à emporter, ajouter des articles, variantes, options et notes, déplacer le ticket et suivre la préparation |
| Cuisine | Consulter les commandes et avancer leur préparation |
| Caisse | Droits du service, séparation, réunion, transmission des tickets et confirmation des changements de statut web |
| Responsable | Droits de caisse et archivage des tickets du service |

Seul le poste principal gère les associations. L’encaissement reste sur la caisse principale pour les tickets partagés. Aucun poste associé ne peut piloter un terminal, ouvrir un tiroir, imprimer, rembourser ou encaisser via ce service.

La vue **Plan** utilise les positions de la salle lorsqu’elles sont disponibles. La grille reste accessible. Les tables occupées par un ticket de caisse sont indisponibles. Un ticket préexistant en caisse reste géré sur celle-ci. Une modification concurrente refusée affiche la version actuelle. Relisez le ticket avant de réessayer.

La mise en préparation verrouille les articles. Séparez des quantités ou réunissez des tickets de même étape avant la transmission. **Transmettre en caisse** enregistre un seul brouillon et bloque toute nouvelle transmission du ticket. Vérifiez le montant final sur la caisse. L’archivage enlève le ticket du tableau de service sans annuler une vente.

En formation, la salle ne relaie aucune commande de la boutique réelle. En service, **Commandes web** présente les articles et le numéro des commandes en cours, sans coordonnées de facturation. La caisse interroge la boutique connectée toutes les 30 secondes environ. Un changement de statut web nécessite une connexion, les droits de la boutique et une confirmation. Les changements de préparation des tickets de salle restent indépendants des commandes web.

## Navigateur et accès distant

Sur une tablette avec navigateur, utilisez **Invitation web** si le Wi-Fi est activé, ou créez une invitation après avoir configuré HTTPS. La tablette doit faire confiance au certificat et pouvoir joindre le poste principal. Un navigateur ne peut pas utiliser le QR natif Wi-Fi. L’onglet conserve son accès pour la durée du service.

Une application secondaire associée par Wi-Fi reçoit aussi l’adresse web si celle-ci est configurée. Lors d’une reconnexion, elle essaie d’abord le réseau local puis l’adresse HTTPS. Les deux itinéraires doivent joindre **la même caisse**. La perte d’internet seule laisse fonctionner le réseau local.

Utilisez un nom HTTPS dédié dont le certificat est reconnu par chaque appareil. Exemple PowerShell pour une adresse privée fixe sur le réseau du commerce, à adapter à l’installation locale.

```powershell
$env:CAISSE_SERVICE_ORIGIN = 'https://service.example.test:9443'
$env:CAISSE_SERVICE_BIND = '192.168.10.20'
$env:CAISSE_SERVICE_PORT = '9443'
$env:CAISSE_SERVICE_CERT = 'C:\Caisse\certificates\chain.pem'
$env:CAISSE_SERVICE_KEY = 'C:\Caisse\certificates\private.pem'
.\caisse.bzh.exe
```

Le nom doit continuer à pointer vers le poste sur le DNS local pendant une panne internet. Réservez l’accès réseau aux appareils autorisés. Pour les utilisateurs distants, faites aboutir le même nom au même poste via un VPN ou une passerelle HTTPS privée. Le service ne crée aucune entrée DNS, règle de pare-feu, passerelle ou adresse publique.

Pour terminer HTTPS sur un proxy local installé sur le poste, définissez seulement `CAISSE_SERVICE_ORIGIN` et éventuellement `CAISSE_SERVICE_PORT` (9443 par défaut). Le proxy transmet la racine du site à `http://127.0.0.1:9443`. Conservez l’en-tête Host public avec son port éventuel, l’origine HTTPS et la mise à niveau WebSocket sur `/events`. Le port aléatoire de la fenêtre principale reste privé. Ne le publiez pas. Gardez les clés hors du dépôt et des journaux.

## Coupure et reprise

- En cas de coupure internet, les appareils locaux continuent à travailler tant que la caisse principale est accessible. La file de brouillons reprend dans l’ordre au retour de la connexion.
- Si le poste principal est inaccessible, la saisie se suspend. L’appareil se reconnecte avec son état à jour et reprend la modification en attente avec le même identifiant. Aucune autre caisse ne prend automatiquement la main.
- Après un arrêt, rouvrez le même profil, la même boutique, le même mode et la même journée. En boutique et en formation, le coffre du système protège deux copies locales. Une copie valide permet de restaurer un fichier endommagé. Si les deux sont illisibles, conservez le profil et demandez une assistance. Ces copies résident sur le même disque.
- Si **À vérifier sur la caisse** apparaît, contrôlez le brouillon, le journal et la file de synchronisation. Ne recréez jamais une commande dont la transmission est incertaine.
- Dans **Poste → Impressions en attente…**, les tickets automatiques scellés envoyés à une imprimante réseau ou à une file brute sont repris après un échec avant envoi. En cas de doute sur l’envoi, vérifiez la sortie et le journal avant d’archiver le travail. Demandez ensuite un duplicata uniquement si nécessaire.
- Pendant une assistance Manage autorisée, **Diagnostic** affiche la version et les compteurs du poste dans la fenêtre partagée. Les champs sensibles masquent ce panneau.

## Reproduire les essais isolés

Avec les dépendances installées et le moteur PRISM de la plateforme disponible dans `aot/`, lancez `npm test`, `npm run test:desktop` puis `npm run test:shop`. Pour tester un paquet Windows, passez le dossier `resources` et le nombre de ventes par caisse à `npm run test:shop -- "chemin/vers/resources" 1000`.

Le test utilise deux processus de caisse de formation et quatre sessions WebSocket sur une même machine. Il vérifie séparément les montants des ventes, les conflits, les reprises de connexion, les transmissions vers un registre simulé et les impressions simulées. Les tests de démonstration et les essais isolés du 21 décembre 2026 ne valident aucun paiement réel, équipement physique ou déploiement web public.
