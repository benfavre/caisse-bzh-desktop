# caisse.bzh 2.0.0 — Moteur natif Pure AOT (Windows, macOS, Linux)

- **Exécution 100 % native (Pure AOT)** : la caisse tourne désormais directement sur le moteur natif compilé **PRISM / Perry** embarqué dans l'application, sans charger de page web distante. Démarrage en moins de 100 ms, réactivité instantanée à chaque touche et fonctionnement hors ligne natif.
- **Rendu incrémental sans scintillement** : mise à jour DOM structurelle en place qui préserve le focus clavier, la position du curseur dans les champs de recherche et les visuels produits, avec isolation modale (`inert`) et validation sans perte des formulaires.
- **Connexion marchand complète (3 onglets)** : connectez votre poste par **Mot de passe**, **Code SMS** ou **Téléphone (QR)** directement depuis la barre supérieure.
- **Ventes hors ligne sur ordinateur et navigateur.** Une caisse autorisée peut encaisser pendant une coupure, conserver les ventes dans un journal chiffré et imprimer un ticket provisoire. Au retour de la connexion, la barre d’état indique les ventes transmises et celles à vérifier. Un paiement en ligne au résultat incertain reste bloqué.
- **Impression des tickets.** La caisse utilise les montants du ticket scellé. Si la transmission à l’imprimante est incertaine, vérifiez le papier avant de demander un duplicata.
- **Téléassistance avec curseur collaboratif** : partagez votre écran avec l'équipe support Manage (curseur visible en temps réel, prise en main à la demande, arrêt instantané).
- **Ergonomie caisse de bureau** : thème clair parchemin par défaut avec bascule **Affichage → Thème (Clair / Sombre)** et raccourcis clavier rapides (`Ctrl+F` / `/`, `Échap`, `F2` Article libre, `F4` Commandes, `F8` / `Ctrl+Entrée` Encaisser).
- **Auto-récupération** : redémarrage automatique et transparent du moteur natif en cas d'interruption inattendue.
