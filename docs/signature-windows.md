# Signature du téléchargement Windows

Le Microsoft Store signe son paquet AppX lors de la publication. Le workflow `store.yml` reste indépendant de la signature de l’installateur NSIS.

Pour l’installateur direct, attendre la validation de l’identité publique dans Azure Artifact Signing et créer un profil de confiance publique dans le compte existant en Europe du Nord. Limiter le rôle **Artifact Signing Certificate Profile Signer** au profil concerné.

Dans GitHub Actions, définir les secrets `WINDOWS_AZURE_TENANT_ID`, `WINDOWS_AZURE_CLIENT_ID` et `WINDOWS_AZURE_CLIENT_SECRET` pour l’identité de signature. Définir les variables `WINDOWS_SIGNING_PROFILE` (nom du profil) et `WINDOWS_SIGNING_PUBLISHER` (sujet complet du certificat, tel que le donne `Get-AuthenticodeSignature` sous Windows). Ne pas associer `WIN_CSC_LINK` à ce mode de signature.

Dès qu’une des deux variables est renseignée, une configuration incomplète bloque la compilation Windows. Tant que les deux variables sont absentes, la chaîne de publication conserve son comportement antérieur et peut produire un installateur sans signature.

Lancer **Desktop releases** en mode `verification_only` sur une branche avant de créer une étiquette de version. Contrôler les signatures et les horodatages de l’installateur, de l’application, du moteur PRISM et du programme de désinstallation. Le test vérifie aussi le sujet enregistré pour les futures mises à jour et l’intégrité du moteur après installation.

Publier les fichiers signés dans une nouvelle version avec le manifeste et les sommes de contrôle générés ensemble. Toute signature ajoutée après publication invalide les sommes de contrôle existantes.
