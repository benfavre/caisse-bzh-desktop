# caisse.bzh 2.1.0 pour Windows, macOS et Linux

Mises à jour de confort caisse, réglages matériel complets et correctifs sur le moteur natif PRISM AOT.

- **Imprimante réseau directe (TCP 9100), tiroir-caisse et réimpression.** Configurez une imprimante thermique LAN (Epson TM / Star LAN sur IPv4 privée) avec test de connexion TCP, ouvrez le tiroir-caisse (`ESC p` Pin 2 / Pin 5) manuellement (`Ctrl+Maj+D`) ou automatiquement sur règlement espèces, choisissez la politique d’impression (automatique, confirmation ou éco-ticket sur demande) et réimprimez le dernier ticket scellé (`Ctrl+Maj+R`).
- **Douchette USB / Bluetooth et normalisation AZERTY.** Sensibilité configurable (USB rapide ou Bluetooth), testeur de scan intégré dans Réglages > Périphériques, et correction automatique des codes scannés en caractères AZERTY (`&é"'(-è_çà` -> `1234567890`) lorsque Verr. Maj. est activé.
- **Afficheur client (2e écran) et confort opérateur.** Fenêtre client dédiée sur second écran (lignes du panier, total TTC et monnaie à rendre), retours sonores configurables (scan, encaissement, erreur), verrouillage automatique par code PIN après inactivité, thème Clair / Sombre / Système persisté, bouton tactile de sortie en mode kiosque et icône dans la zone de notification.
- **Diagnostic et clonage multi-caisses.** Nouvel onglet Système avec état du moteur AOT et de la file hors ligne, test de liaison TCP du TPE Concert, révocation des appareils LAN autorisés, export d’un pack de diagnostic anonymisé et export/import JSON de la configuration du poste pour dupliquer rapidement vos réglages d’une caisse à l’autre.
- **Correctifs de réglages.** Correction de l’ouverture des onglets Impression/Étiquettes depuis la caisse, des boutons d’outils rapides, du respect du réglage Notifications de bureau et de la liste des raccourcis clavier v2.

Avant la mise à jour, terminez les opérations en cours et vérifiez la synchronisation du poste. Sous macOS, choisissez la version Apple Silicon ou Intel selon votre Mac (signées et notariées par Apple). Sous Windows, si la signature Authenticode n’est pas active sur la version publiée, SmartScreen peut afficher un avertissement.
