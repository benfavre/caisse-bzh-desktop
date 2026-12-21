# Signature du téléchargement Windows

Le Microsoft Store signe son paquet AppX lors de la publication. Le workflow `store.yml` reste indépendant de la signature de l’installateur NSIS.

Pour l’installateur direct, attendre la validation de l’identité publique dans Azure Artifact Signing et créer un profil de confiance publique dans le compte existant en Europe du Nord. Limiter le rôle **Artifact Signing Certificate Profile Signer** au profil concerné.

Dans GitHub Actions, définir les secrets `WINDOWS_AZURE_TENANT_ID`, `WINDOWS_AZURE_CLIENT_ID` et `WINDOWS_AZURE_CLIENT_SECRET` pour l’identité de signature. Définir les variables `WINDOWS_SIGNING_PROFILE` (nom du profil) et `WINDOWS_SIGNING_PUBLISHER` (sujet complet du certificat, tel que le donne `Get-AuthenticodeSignature` sous Windows). Ne pas associer `WIN_CSC_LINK` à ce mode de signature.

Une configuration partielle bloque la compilation. Pour un certificat PFX à la place du profil Azure, utilisez les secrets `WIN_CSC_LINK` et `WIN_CSC_KEY_PASSWORD` avec `WINDOWS_SIGNING_PUBLISHER`, sans `WINDOWS_SIGNING_PROFILE`. Sur un tag de publication, le workflow impose `REQUIRE_WINDOWS_SIGNING=true`. Sans identité configurée, seuls les essais internes hors tag peuvent produire un installateur Windows non signé.

Lancer **Desktop releases** en mode `verification_only` sur une branche avant de créer une étiquette de version. Contrôler les signatures et les horodatages de l’installateur, de l’application, du moteur PRISM et du programme de désinstallation. Le test vérifie aussi le sujet enregistré pour les futures mises à jour et l’intégrité du moteur après installation.

Publier les fichiers signés dans une nouvelle version avec le manifeste et les sommes de contrôle générés ensemble. Toute signature ajoutée après publication invalide les sommes de contrôle existantes.
