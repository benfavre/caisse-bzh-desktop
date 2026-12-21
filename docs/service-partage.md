# Service partagé entre caisse et tablettes

Cette préversion permet de prendre une commande sur un appareil, de la compléter sur un autre, de changer de table et de suivre sa préparation. Un seul poste de caisse conserve les tickets du service. Les autres appareils ouvrent la même salle dans leur navigateur. Le poste principal doit rester allumé et joignable.

## Essai sans compte

Avec les dépendances installées, exécutez `npm run demo:service`. Sous Windows, vous pouvez aussi extraire toute l’archive de démonstration et ouvrir `Caisse-Service.exe`. Le programme ouvre deux fenêtres distinctes, **Caisse principale** à gauche et **Tablette** à droite. Les données de formation sont enregistrées dans le profil séparé `Caisse-Service-Demo`. La démo autonome ne se connecte à aucune boutique.

1. Dans **Tablette**, choisissez **Table 1** puis **Galette complète**.
2. Sur la caisse principale, sélectionnez cette table et ajoutez **Jus de pomme**. Les deux tickets doivent afficher 13,00 €.
3. Déplacez le ticket vers une table libre. Passez à **En préparation** sur la caisse, puis **Prêt** et **Servi** depuis la tablette.
4. Fermez la fenêtre principale et relancez le programme. Retrouvez la table et le ticket. **Archiver** retire le ticket de la salle.

## Utilisation dans l’application de bureau

Ouvrez **Poste → Service partagé…** sur une seule caisse. Sans connexion à une boutique, vous verrez la salle de démonstration. Avec une session boutique, la caisse utilise son catalogue en cache, ses tables et le coffre du système. La salle distingue la boutique, le jour de service et le mode formation. Les prix affichés sont indicatifs. Seuls les articles simples sans option ni variante sont proposés.

Sélectionnez **Associer un appareil** pour chaque nouvel appareil. Un lien ou QR est utilisable une fois pendant deux minutes. Le dernier lien remplace le précédent. Gardez le lien privé. Le navigateur conserve son accès dans l’onglet. **Déconnecter les appareils** révoque tous les accès et le lien en attente. Fermer la fenêtre de service arrête le partage. Pour reprendre après fermeture, ouvrez la même salle et associez les appareils à nouveau.

Une table déjà occupée reste indisponible. Si deux personnes tentent de changer la même version d’un ticket, la première modification enregistrée est conservée. L’autre écran affiche la version actuelle et demande de vérifier le ticket. Le passage en préparation verrouille les articles. La caisse peut encore déplacer le ticket avant transmission.

Seule la caisse principale peut choisir **Transmettre en caisse** sur un ticket du service. Elle crée un brouillon dans le journal habituel et verrouille les lignes et la table dans la salle. Vérifiez le montant final et encaissez sur la caisse. Les tablettes ne peuvent ni encaisser, ni rembourser, ni piloter le terminal ou les imprimantes. Les étapes de préparation sont partagées dans la salle. Elles ne déclenchent aucun envoi en cuisine ou changement de statut d'une commande web. Les tickets existants de la caisse occupent leurs tables mais ne sont pas importés pour modification.

## Accès Wi-Fi et web

Par défaut, le service écoute uniquement sur cet ordinateur. Pour une tablette, configurez le poste avant de lancer l’application. Utilisez un nom HTTPS dédié dont le certificat est reconnu par chaque appareil. Exemple PowerShell pour une adresse privée fixe sur le réseau du commerce, à adapter à l’installation locale.

```powershell
$env:CAISSE_SERVICE_ORIGIN = 'https://service.example.test:9443'
$env:CAISSE_SERVICE_BIND = '192.168.10.20'
$env:CAISSE_SERVICE_PORT = '9443'
$env:CAISSE_SERVICE_CERT = 'C:\Caisse\certificates\chain.pem'
$env:CAISSE_SERVICE_KEY = 'C:\Caisse\certificates\private.pem'
.\Caisse-Service.exe
```

Le nom doit continuer à pointer vers le poste sur le DNS local pendant une panne internet. Réservez l’accès réseau aux appareils autorisés. Pour les utilisateurs distants, faites aboutir le même nom au même poste via un VPN ou une passerelle HTTPS privée. Le service ne crée aucune entrée DNS, règle de pare-feu, passerelle ou adresse publique.

Pour terminer HTTPS sur un proxy local installé sur le poste, définissez seulement `CAISSE_SERVICE_ORIGIN` et éventuellement `CAISSE_SERVICE_PORT` (9443 par défaut). Le proxy transmet la racine du site à `http://127.0.0.1:9443`. Conservez l’en-tête Host public avec son port éventuel, l’origine HTTPS et la mise à niveau WebSocket sur `/events`. Le port aléatoire de la fenêtre principale reste privé. Ne le publiez pas. Gardez les clés hors du dépôt et des journaux.

## Coupure et reprise

- **Internet coupé, Wi-Fi actif**. Les commandes et les statuts restent partagés tant que la caisse est joignable localement. Les brouillons transmis s’accumulent dans la file de la caisse et repartent dans l’ordre au retour de la connexion. Un ticket en cours reste dans la salle tant que la caisse ne l’a pas transmis.
- **Appareil déconnecté de la caisse**. La saisie se suspend. L’onglet tente de reprendre la connexion, retrouve l’état courant et peut soumettre à nouveau la même modification en attente avec son identifiant initial. Les appareils distants rejoignent eux aussi l’état courant après la coupure.
- **Résultat incertain**. Si la salle indique **À vérifier sur la caisse**, contrôlez le brouillon, le journal et la file de synchronisation avant toute intervention. Conservez le profil. Ne recréez pas une commande dont la transmission est incertaine. Une réponse tardive ne doit pas écraser le travail d’une salle rouverte.

## Vérification isolée du 21 décembre 2026

Les tests de `tests/service.test.mjs` couvrent les conflits, les liens à usage unique, la reprise, la révocation, l’isolation des boutiques et la file de brouillons avec un serveur simulé. Le test HTTPS/WSS utilise un certificat temporaire sur la boucle locale si OpenSSL est disponible. `npm run test:desktop` exerce le menu et deux sessions Electron. La vérification Windows 11 comprend deux fenêtres, l’ajout d’un article de chaque côté et la restauration après redémarrage. Aucun essai en boutique, accès internet public ou paiement réel.
