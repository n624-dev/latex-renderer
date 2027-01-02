---
slug: web
category: Application web
title: Convertir des documents dans le navigateur
description: Créez un PDF à partir d’un fichier TeX ou d’une archive ZIP et retrouvez vos conversions précédentes.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "29f0930c826f"
translatedFrom: "7088d0fc72bc"
---

## Créer un PDF dans le navigateur {#ブラウザでpdfへ変換}

**Arrêt d’urgence** — Les nouvelles demandes, les consultations et les téléchargements sont bloqués. Les transferts s’arrêtent. Les rendus en cours retournent dans la file jusqu’à ce qu’un administrateur relance le service. Même un bref arrêt remet les aperçus, les vérifications de PDF et les tests de documents en file d’attente.

1. Ouvrez l’[application web](/app/) et connectez-vous avec la méthode indiquée par l’administrateur.
2. Sélectionnez les fichiers ou déposez-les sur la page.
   - Pour un document constitué d’un seul fichier, sélectionnez directement le `.tex`.
   - S’il comporte des images, une bibliographie ou plusieurs `.tex` (par exemple via `\input`), sélectionnez tous les fichiers ensemble ou choisissez le dossier sous **Dossier du projet**. Vous pouvez aussi les déposer sur la page ou utiliser un seul `.zip`. Consultez les [fichiers acceptés et la structure du ZIP](/fr/docs/projects/).
   - Si vous sélectionnez uniquement des fichiers `.tex`, choisissez de convertir chacun comme un document indépendant ou tous ensemble comme un seul document. La conversion groupée est présélectionnée lorsque `main.tex` en fait partie.
   - Les fichiers masqués et les types non acceptés d’un dossier ne sont pas envoyés. La page les énumère avant la conversion.
3. Un `main.tex` au premier niveau est le document principal (le point d’entrée). S’il est absent et qu’il y a plusieurs fichiers `.tex`, choisissez le document principal.
   - Avant l’envoi, le navigateur recherche les fichiers manquants. Pour chacun, il indique le fichier et la ligne qui y font référence. Cliquez sur **Ajouter un fichier** pour le placer au chemin attendu ou lancez la conversion sans l’ajouter. La vérification peut ignorer les noms créés par des macros.
4. Cliquez sur **Convertir en PDF**. Une fois l’opération terminée, la page des résultats affiche le PDF et les aperçus des pages.

Choisissez un dossier ou un ZIP puis **Envoyer sans convertir** pour enregistrer une Source temporaire sans créer de projet ni de tâche. Vous pouvez filtrer l’historique par état.

Les tâches dont l’état est inconnu comptent dans la limite de trois. Si des documents sont en attente, cliquez sur **Renvoyer** une fois la connexion rétablie. Le navigateur reprend le suivi des tâches acceptées.

Si vous convertissez plusieurs documents séparément sur téléphone, ouvrez **Autres actions** sur la ligne de la conversion qui a échoué et sélectionnez **Choisir les fichiers corrigés**.

Pour utiliser un moteur autre que LuaLaTeX, sélectionnez-le dans **Destination et options de sortie → Moteur**. L’[environnement de rendu](/app/environment/) indique les moteurs disponibles et les vérifications réalisées pour le PDF et les SVG. pLaTeX et upLaTeX nécessitent la collection japonaise sur le serveur.

**Vérifier les polices** Ouvrez la source envoyée ou le menu d’une révision enregistrée. La vérification utilise le moteur et les polices sélectionnés. Elle ne télécharge ni ne remplace de police. Enregistrez les modifications dans une nouvelle révision. **Exemple de texte (facultatif)** Limitez le texte à 32 caractères. Certains, comme les émojis, comptent double. L’enregistrement seul ne confirme ni le chargement, ni la composition des glyphes, ni l’incorporation dans le PDF. Vérifiez le journal et le PDF.

**[Polices](/app/fonts/)** Consultez l’espace utilisé. Sélectionnez un nom pour voir les styles, la date d’ajout et la licence. Avant le partage, vérifiez les restrictions d’incorporation de chaque style.

Dans la [gestion des polices](/admin/fonts/), dépliez une ligne des mises à jour automatiques pour voir l’historique d’une police partagée que vous avez ajoutée. Vos autres historiques figurent sous la liste. Les polices appartenant aux utilisateurs ordinaires sont exclues des mises à jour hebdomadaires.

**Si la suppression a été reportée** Le serveur a conservé l’ancienne version. Avant de réessayer, il vérifiera si la suppression est sans risque.

Choisissez une source autorisée. Recherchez un nom dans Google Fonts et Fontsource. Dans Fontsource, choisissez un sous-ensemble. La dernière version au format WOFF2 est utilisée. Dans GitHub Releases, saisissez `owner/repository` et choisissez un fichier. La dernière version stable est présélectionnée. L’envoi de fichiers dépend d’une autorisation distincte.

Tous les styles et familles liés sont ajoutés ensemble. Sélectionnez les polices dans les options de conversion ou en enregistrant une révision dans l’éditeur. LuaLaTeX ou XeLaTeX requis. Polices variables avec LuaLaTeX uniquement. Choisissez jusqu’à 16 groupes. La limite pour tous les styles réunis est de 64 fichiers et 64 Mio. Enregistrez la révision pour utiliser ces polices au prochain aperçu. Les tâches existantes gardent cette version. La désactivation bloque les nouvelles conversions. Toute tâche ou révision qui l’utilise empêche sa suppression. Une fois le projet supprimé, ses révisions ne bloquent plus la suppression de la police.

Avant de relancer la conversion, vérifiez les noms de fichiers et les versions des polices fixées dans le résultat ou le menu de l’historique. Le PDF d’origine reste intact. Les versions actuelles ne remplacent pas les versions invérifiables. Les détails de la conversion indiquent aussi la famille et le style de la police lorsque ces informations sont disponibles. Les détails de production indiquent les polices utilisées dans le PDF.

Les polices envoyées sont privées. Seuls les administrateurs peuvent partager les leurs. Les autres utilisateurs peuvent lire l’original via TeX. Ne partagez que si la redistribution est autorisée.

Vérifiez les conditions de chaque fichier avant le partage. Une interdiction affichée ne bloque pas l’action. L’administrateur doit déterminer si le partage est autorisé.

## Modifier un document dans le navigateur {#ブラウザーで文書を編集する}

1. Ouvrez un document dans [Projets](/app/projects/) et sélectionnez **Modifier le TeX**. Un nouveau projet contient un fichier `main.tex` vide. Vous pouvez aussi choisir un modèle.
2. Les modifications sont automatiquement enregistrées dans le brouillon. Utilisez **Joindre un fichier** pour ajouter des images ou une bibliographie.
3. Activez **Compilation automatique** pour actualiser le PDF lorsque vous cessez de saisir du texte. Pour l’actualiser immédiatement, cliquez sur **Compiler**.
4. Cliquez sur **Enregistrer une version** pour conserver les fichiers sources dans l’historique. Utilisez **Modifier à partir de cette révision** pour reprendre une version enregistrée. Si un brouillon existe, une confirmation est demandée avant son remplacement.

Ajoutez des fichiers avec **⋯** dans le volet du code. Le menu **⋯** à côté du bouton de compilation permet d’enregistrer une révision et d’ouvrir les paramètres. Le menu d’affichage du PDF propose le zoom et le format PNG.

En cas d’échec de compilation, le brouillon et le dernier PDF valide sont conservés. Sélectionnez une erreur indiquant le fichier et la ligne pour accéder à cette ligne. Sur mobile, basculez entre **Code**, **PDF** et **Erreurs**. Si le PDF tarde à s’afficher, choisissez **PNG (aperçu léger)**.

Les aperçus temporaires sont disponibles uniquement dans l’éditeur. Pour conserver un PDF, téléchargez-le avec **Enregistrer le PDF**.

L’éditeur utilise UTF-8. Ouvrez les fichiers Shift_JIS ou EUC-JP dans un éditeur de texte avec leur encodage d’origine, vérifiez leur affichage et enregistrez une copie en UTF-8. Joignez cette copie sous le même nom et confirmez le remplacement.

## Obtenir les équations et schémas TikZ en SVG {#数式や-tikz-を-svg-で取得する}

1. Avant la conversion, ouvrez **Destination et options de sortie** et cochez **Exporter aussi les formules et TikZ en SVG**.
2. Vous pouvez télécharger le PDF dès qu’il est prêt.
3. Si le résultat indique **Réussite partielle**, le PDF est prêt, mais l’extraction des SVG a échoué. Enregistrez d’abord le PDF puis, si nécessaire, cliquez sur **Réessayer uniquement le SVG**.

Seul l’aperçu PNG de la première page est créé initialement. Les autres sont générés lorsque vous les ouvrez. Le PDF terminé peut être téléchargé pendant la préparation des aperçus. Consultez [Obtenir les PDF, PNG et SVG](/fr/docs/outputs/).

## Retrouver ses documents et résultats {#以前の文書や結果を開く}

Les heures suivent le fuseau horaire du navigateur. En cas de changement d’heure, repérez le décalage indiqué sous le titre par ① ou ② à côté de l’heure.

- **[Historique](/app/history/)** affiche l’avancement et les fichiers générés. Vous pouvez revenir à la même page de résultats après avoir fermé le navigateur.
- **[Projets](/app/projects/)** affiche les documents et les révisions enregistrés. Pour reconvertir un jeu de sources antérieur, ouvrez la révision et cliquez sur **Convertir à nouveau**.
- Ouvrez [Stockage](/app/storage/) dans le menu du compte. Les résultats les plus volumineux apparaissent en premier. Vous pouvez aussi afficher les plus récents ou les plus anciens en premier avant de choisir ceux à supprimer. Sauvegardez d’abord les entrées sans projet.
- L’**[environnement de rendu](/app/environment/)** permet de rechercher les paquets LaTeX et les polices disponibles sur le serveur. En cas d’avertissement sur l’inventaire, les résultats proviennent d’une liste non vérifiée. La recherche d’extensions peut aussi inclure des noms de distributions et des fichiers auxiliaires.

L’historique se met à jour automatiquement. Le PDF, l’aperçu et le journal peuvent expirer séparément. Les conversions expirées restent visibles jusqu’à la fin de conservation de leur fiche. Supprimer une conversion la retire de l’historique. En cas d’échec, consultez le message original. Pour une révision enregistrée, le lien du fichier et de la ligne ouvre l’éditeur.

Ouvrez une conversion dans l’historique. Les détails indiquent la durée des étapes et signalent les fichiers et polices déclarés par le document. Le JSON contient toutes les données. Comparez deux PDF du même projet. Les métadonnées, le texte extrait et les images des pages sont vérifiés séparément. Un élément non vérifié ne vaut pas égalité. Ouvrez les pages différentes dans chaque aperçu.

Les noms, l’incorporation et les sous-ensembles des polices du PDF sont comparés séparément des versions enregistrées fixées pour chaque tâche. Aucune nouvelle inspection ne démarre. Les données absentes ou partielles sont ignorées.

Le propriétaire peut consulter les motifs et les échéances de conservation dans la conversion et le projet. Avant d’enregistrer, choisissez **Vérifier les modifications**. Comparez les échéances actuelle et proposée du résultat concerné. Si des résultats expirent immédiatement, leur nombre s’affiche.

Ouvrez le projet pour les nouvelles conversions ou le détail d’un résultat non protégé pour lui seul. Dans **Durée de conservation (heures)**, saisissez un entier dans la limite indiquée ou choisissez **Hériter de la durée**. Un résultat hérite de la durée du projet. La page de stockage empêche de supprimer les versions finales et les résultats conservés séparément.

Après expiration du résultat, vous pouvez relancer la conversion depuis l’historique si les fichiers d’origine et la tâche sont encore disponibles et que vous avez toujours le droit de convertir des fichiers.

## Télécharger une source {#source-downloads}

**Stockage → Fichiers d’entrée** — Recherchez par partie du chemin, nom ou ID du projet ou date de création (fuseau horaire de l’appareil). Vous pouvez combiner ces filtres. La recherche inclut les entrées liées à un projet et téléchargeables séparément.

Chaque page indique combien de sources la recherche par nom a ignorées faute de liste de fichiers.

Connectez-vous avec le compte propriétaire de la source. Ouvrez les détails de la source depuis le résultat d’une tâche ponctuelle ou accédez à `/app/sources/<sourceId>/` si vous connaissez son identifiant. La page indique sa disponibilité et permet de télécharger le ZIP d’origine ou un fichier tant que la source reste conservée et éligible.

Les détails de la source affichent vos conversions de cette source, de la plus récente à la plus ancienne. La source et les résultats ont des dates d’expiration distinctes. Choisissez une conversion par date et par moteur pour l’ouvrir ou enregistrer le PDF, les fichiers SVG ou le ZIP complet selon leur disponibilité. La page suivante affiche les conversions plus anciennes.

**Télécharger la source et les résultats en ZIP**, dans le résultat d’une tâche ponctuelle, réunit le `source.zip` d’origine et les résultats disponibles dans un seul ZIP. Le ZIP source d’une révision enregistrée se télécharge depuis la page du projet.

Pour un projet enregistré, le ZIP contient le `source.zip` de la révision utilisée pour la tâche.

## Informations publiques et privées {#公開される情報}

- **Pages nécessitant une connexion.** Connectez-vous à l’application web (`/app/`) pour consulter vos documents et conversions dans l’historique ou sur la page de résultats. Seuls les administrateurs et propriétaires peuvent utiliser l’espace d’administration (`/admin/`). Consultez [Sécurité des comptes et documents](/fr/docs/security/).
- **Pages publiques.** Si vous ne parvenez pas à vous connecter, consultez l’[état du service](/status/) ou le [guide de dépannage](/fr/docs/troubleshooting/). La CLI est disponible dans [Téléchargements](/downloads/) et les spécifications d’intégration dans l’[API publique](/fr/docs/api/).
