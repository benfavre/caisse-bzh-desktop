# Service partagé 2.3.0 · essai interne Windows

Utilisez une boutique fictive et des profils réservés au test. Gardez les terminaux de paiement et les équipements réels déconnectés. Avec une caisse seule, fermer le service interrompt la salle. La reprise automatique exige trois caisses configurées à l’avance et deux postes capables de communiquer.

## Ouvrir la salle

1. Dans **Poste → Service partagé…**, vérifiez la boutique, le mode et la journée. Le mode de démonstration propose huit tables et une carte fictive. Sans configuration réseau, la salle reste sur cet ordinateur.
2. Ouvrez **Wi-Fi et appareils**. En mode simple, activez uniquement l’interface privée du commerce. Une caisse du groupe utilise déjà l’interface configurée. Indiquez un nom de poste et choisissez un rôle. Le nom sert à reconnaître le poste, il ne vérifie pas l’identité de l’opérateur.
3. **Application installée**. Cliquez sur **Créer une invitation**. Sur le second poste, ouvrez **Poste → Rejoindre un service…** et scannez le QR natif ou collez l’invitation complète. Vous pouvez aussi sélectionner la caisse détectée, comparer son empreinte et taper le code de douze caractères. Après huit essais refusés, recréez une invitation.
4. **Tablette dans un navigateur**. Dès que l’accès HTTPS est prêt, choisissez **Associer une tablette**. Ouvrez le QR web sur la tablette. Vérifiez le nom et le rôle sur la caisse et cliquez sur **Autoriser**. Jusqu’à cette validation, aucune commande ne s’affiche. Sur un navigateur compatible, ajoutez la page à l’écran d’accueil et vérifiez sa réouverture avant le service. Si le raccourci utilise un stockage distinct, associez-le directement en collant une nouvelle invitation dans la page de connexion.
5. Les invitations sont confidentielles, à usage unique et valables deux minutes. Une nouvelle invitation remplace la précédente. Les associations durent douze heures au maximum. Rouvrez `/join/` sur le même navigateur ou reprenez l’association dans l’application si le coffre système a pu l’enregistrer. Si une invitation expire ou si le poste actif change avant validation, demandez un nouveau QR.
6. **Wi-Fi et appareils** affiche le rôle, la dernière activité et la batterie, lorsque le navigateur la communique. Utilisez **Retirer** en cas de perte, puis vérifiez que la session se ferme. **Déconnecter tous les appareils** invalide aussi les invitations. Oublier un poste localement ne remplace pas sa révocation par la caisse.

## Travailler à plusieurs

| Rôle | Actions |
| --- | --- |
| Service | Ouvrir une table ou un ticket à emporter, ajouter des articles, variantes, options et notes, déplacer le ticket, suivre la préparation |
| Cuisine | Consulter les commandes et avancer la préparation |
| Caisse | Droits du service, séparation, réunion et transmission des tickets, changements de statut web confirmés |
| Responsable | Droits de caisse et archivage |

Les postes de caisse qui hébergent la salle contrôlent les associations. Le service partagé ne donne accès à aucun encaissement, remboursement, terminal, tiroir ou envoi à l’imprimante. Les paiements et les files du poste restent gérés en caisse.

La vue **Plan** utilise les positions disponibles. Les tables déjà occupées en caisse restent indisponibles. L’écran indique qui consulte le ticket. Après un conflit, relisez la dernière version avant de modifier à nouveau. La mise en préparation verrouille les articles. La cuisine regroupe les lignes par service et indique un retard après quinze minutes de préparation. Séparez des quantités ou réunissez des tickets de même étape avant de transmettre.

**Transmettre en caisse** enregistre un brouillon unique. Vérifiez le montant final en caisse. L’archivage enlève le ticket du tableau de service sans annuler une vente. En formation, la salle ne relaie aucune commande de la boutique réelle. En service, la vue web affiche les commandes sans coordonnées de facturation. Une modification du statut web exige une connexion, les droits de la boutique et une confirmation.

## Préparer trois caisses sur un réseau de test

Utilisez trois machines distinctes sur le même réseau privé, avec des IPv4 réservées. Depuis le dépôt et ses dépendances installées avec `npm ci`, ou depuis le kit de préparation décompressé, exécutez une seule fois sous Node.js 22 sur un ordinateur de confiance. Le dossier de sortie doit être neuf, privé et hors du dépôt.

```powershell
node scripts/prepare-tills.mjs C:\Caisse\groupe-test 192.168.10.21 192.168.10.22 192.168.10.23
```

Transférez uniquement `poste-1.json` au premier poste, `poste-2.json` au deuxième et `poste-3.json` au troisième. Restreignez les droits de chaque fichier au compte de la caisse. Ne dupliquez jamais un poste, sa clé ou son profil. Le jeton du relais est distinct. Ne publiez aucun secret, QR ou fichier de groupe. Réservez TCP 41763 aux appareils du réseau privé et UDP 41762 à la découverte. En mode simple, le port TCP est dynamique.

Sur chaque machine, quittez complètement l’application puis lancez-la avec son propre fichier, par exemple sur la première depuis le dossier de l’application.

```powershell
$env:CAISSE_TILL_GROUP = 'C:\Caisse\poste-1.json'
$env:CAISSE_SERVICE_RESUME = '1'
.\caisse.bzh.exe
```

La reprise au démarrage est facultative et exige une session de boutique restaurée. En démonstration, ouvrez **Service partagé** sur chaque caisse. Utilisez la même boutique, journée, carte, disposition et mode. Vérifiez le numéro de l’hôte avant la première commande. Deux caisses doivent enregistrer le changement avant confirmation. En cas de panne, les postes encore reliés choisissent un hôte. Le poste isolé cesse de valider les changements et se resynchronise à son retour.

Les certificats du groupe sont valables un an. Pour changer de groupe, d’adresses ou de certificats, clôturez les tickets et rapprochez toutes les files avant d’arrêter les trois services. Gardez les profils d’origine pour récupération. Préparez un nouveau groupe sur des profils de test vierges. Retirez les variables et relancez les applications pour revenir au mode simple après clôture. Les historiques locaux et répliqués sont distincts.

## Configurer les tablettes et le relais

Réservez une origine HTTPS dédiée à chaque boutique. La caisse ne crée ni nom DNS, ni règle de pare-feu, ni certificat public. Les navigateurs doivent reconnaître les certificats. Les exemples utilisent des domaines fictifs.

**Accès direct**. Sur chaque poste, définissez son propre nom et son IP privée. Le DNS local doit fonctionner sans internet. Donnez aux trois postes la même liste de secours, limitée à trois origines HTTPS de confiance appartenant au même groupe.

```powershell
$env:CAISSE_SERVICE_ORIGIN = 'https://poste1.example.test:9443'
$env:CAISSE_SERVICE_BIND = '192.168.10.21'
$env:CAISSE_SERVICE_PORT = '9443'
$env:CAISSE_SERVICE_CERT = 'C:\Caisse\certificates\chain.pem'
$env:CAISSE_SERVICE_KEY = 'C:\Caisse\certificates\private.pem'
$env:CAISSE_TABLET_ROUTES = 'https://poste1.example.test:9443,https://poste2.example.test:9443,https://poste3.example.test:9443'
```

Si un proxy local termine HTTPS, définissez seulement l’origine, la liste et éventuellement le port. Le proxy transmet la racine à `http://127.0.0.1:9443`, conserve Host avec son port, Origin et la mise à niveau WebSocket pour `/events` et `/join/events`. Le port aléatoire de la fenêtre opérateur doit rester privé.

**Accès web facultatif**. Sur la passerelle de test et les caisses, définissez `CAISSE_JOIN_ORIGIN` avec la même origine, par exemple `https://salle.example.test`, et fournissez `CAISSE_JOIN_TOKEN` depuis le contenu confidentiel de `relay-token.txt`. Sur la passerelle seule, lancez `node scripts/tablet-relay.mjs`. Le processus écoute sur `127.0.0.1:4396` par défaut, port réglable avec `CAISSE_JOIN_PORT`. Configurez le proxy HTTPS de la passerelle pour transmettre `/join` et `/join/*` sans changer les chemins. Préservez Host, Origin, Authorization et les WebSockets. Excluez les secrets et les en-têtes d’authentification des journaux. Le poste actif ouvre les connexions sortantes. Vérifiez **Relais tablette connecté**.

La tablette ouvre `/join/` et mémorise son association, les origines de secours et les fichiers de l’interface. Testez chaque navigateur, son autorisation de réseau local et ses certificats. Si le relais tombe, une tablette déjà associée peut réessayer les chemins locaux. Sans route locale configurée et accessible, elle doit attendre le retour du relais. L’application secondaire essaie les postes du groupe par Wi-Fi puis l’adresse HTTPS directe communiquée lors de son association.

## Coupure et reprise

- Si internet tombe, les postes reliés localement peuvent continuer sur la salle tant qu’ils disposent de la majorité. Les brouillons en attente restent dans la file de la caisse d’origine. Rallumez ce poste pour terminer leur synchronisation.
- Si deux des trois caisses sont indisponibles, la validation se suspend. Les écrans se reconnectent et reprennent une modification non confirmée avec son identifiant d’origine. La tablette ne crée pas de nouveaux tickets tant qu’elle reste déconnectée.
- Si **À vérifier sur la caisse** apparaît, contrôlez le ticket par identifiant, le journal et les files du poste qui l’a transmis. Une confirmation dans le registre met à jour son état. Ne recréez jamais une transmission ni un paiement dont l’issue est incertaine.
- Pour une réplique illisible, conservez les fichiers et le profil et demandez une assistance. Ne copiez pas le journal d’un autre poste. En boutique, le coffre système protège les fichiers locaux. Les deux copies d’un poste sont sur le même disque.
- Dans **Poste → Impressions en attente…**, vérifiez toute sortie incertaine avant de demander un duplicata. Pendant une assistance Manage autorisée, **Diagnostic** affiche la version et les compteurs du poste. Les champs sensibles masquent ce panneau.

## Reproduire les essais isolés

Avec les dépendances du dépôt et le moteur PRISM de la plateforme dans `aot/`, lancez `npm test`, `npm run test:desktop`, `npm run test:web` puis `npm run test:shop`. Pour le paquet Windows, utilisez `npm run test:shop -- "chemin/vers/resources" 10000 5000`. Les deux nombres sont les totaux de ventes et de commandes partagées.

Les trois caisses de formation exécutent des ventes distinctes du scénario de salle. Ce dernier utilise trois processus de réplication, trois clients de caisse, cinq tablettes et deux cuisines simulés par WebSocket. Il contrôle les totaux, les conflits, les reprises et les brouillons reçus par un registre fictif. Les écritures de cette simulation utilisent le cache du système. Les tests de décembre 2026 ne couvrent ni perte électrique, ni paiement réel, ni matériel physique, ni accès public au relais.
