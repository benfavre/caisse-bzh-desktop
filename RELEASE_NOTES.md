# caisse.bzh 2.3.0 pour Windows x64 · aperçu interne non signé

- Trois caisses configurées peuvent se relayer pendant le service. Si le poste actif s’arrête, les deux autres reprennent les tables, les tickets et la préparation dès qu’elles s’accordent.
- Scannez le QR de la tablette et validez son rôle en caisse. Sur un appareil associé, rouvrez la salle sans rescanner pendant douze heures. L’accès web et les chemins de secours locaux nécessitent une configuration HTTPS.
- Voyez qui consulte un ticket. En cuisine, suivez les plats par service, le temps de préparation et les retards à partir de quinze minutes.
- Vérifiez les transmissions interrompues directement en caisse. Un envoi incertain reste signalé jusqu’à confirmation et le nouveau poste ne le renvoie pas.

Pour les essais, utilisez une boutique fictive. Le [guide du service partagé](docs/service-partage.md) détaille les conditions de reprise et les limites de la préversion.

# caisse.bzh 2.2.0 pour Windows x64 · essai interne non signé

- Associez plusieurs postes sur un réseau privé et confiez à chacun un rôle en salle, en cuisine ou en caisse. L’accès web nécessite une adresse HTTPS configurée sur le poste principal.
- Retrouvez le plan de salle, les commandes à emporter, les variantes, les suppléments et les notes. Les caissiers peuvent séparer ou réunir des tickets avant leur transmission.
- Suivez les commandes web, les transmissions en attente et les impressions à contrôler. Lors d’une assistance autorisée, le bouton **Diagnostic** affiche les compteurs du poste.
- Rouvrez le même service après une interruption pour récupérer le dernier état enregistré. Réassociez les appareils et vérifiez toute transmission incertaine avant de poursuivre.

Utilisez un profil de formation et des données fictives. Cet installateur est destiné aux essais internes. Consultez le [guide du service partagé](docs/service-partage.md).

# caisse.bzh 2.1.1 pour Windows, macOS et Linux

- Le thème sombre s’applique au fond de la caisse, au catalogue et au panier. Les onglets restent lisibles sur les écrans compacts.
- La caisse vérifie l’état des tickets, du service, des paiements et de l’assistance avant d’installer une mise à jour, y compris la nuit. Vous pouvez relancer un téléchargement interrompu.
- Les imprimantes réseau ESC/POS configurées en 58 ou 80 mm reçoivent les lignes du ticket scellé. Lors d’un règlement en espèces, la commande du tiroir précède l’impression. Un duplicata ne rouvre pas le tiroir.
- L’afficheur client reprend le montant et la monnaie rendue du règlement confirmé. La réimpression du dernier ticket reste liée à la boutique connectée.

Avant la mise à jour, terminez les opérations en cours, vérifiez la synchronisation du poste et clôturez le service.
