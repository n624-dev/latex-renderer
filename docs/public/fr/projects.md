---
slug: projects
category: Projets
title: Préparer les fichiers TeX et ZIP
description: Choisissez les fichiers à envoyer, vérifiez les limites et configurez les modèles et bibliographies pour chaque moteur.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "58a9323b37c0"
translatedFrom: "e33ba17897df"
---

## Structure du projet {#構成}

- **Document composé d’un seul fichier.** Envoyez directement le `.tex` dans l’application web ou exécutez `n624-latex main.tex` avec la CLI.
- **Document avec images, bibliographie ou plusieurs sources.** Conservez les chemins relatifs. Dans l’application web, sélectionnez les fichiers ensemble ou un dossier entier. Vous pouvez aussi tout regrouper dans **une archive ZIP**. La CLI accepte directement un dossier.
- **Créer le ZIP.** Sélectionnez le contenu du dossier, par exemple `main.tex` et `images/`, pour le compresser. Si vous incluez le dossier parent, vous devrez spécifier un chemin d’entrée tel que `project/main.tex` lors de la conversion.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Point d’entrée et chemins relatifs**
Le document principal par défaut est `main.tex` à la racine du projet. Même si vous choisissez un fichier `.tex` dans un sous-dossier, par exemple `docs/main.tex`, **la compilation s’exécute toujours depuis la racine du projet**. Pour inclure depuis `docs/main.tex` le fichier `body.tex` situé dans le même dossier, écrivez `\input{docs/body.tex}`. Si vous écrivez `\input{body.tex}`, le compilateur cherchera `body.tex` à la racine.

## Exemple minimal en japonais {#日本語の最小例}

Le moteur par défaut est **LuaLaTeX**. Pour essayer un document en japonais, enregistrez le texte suivant dans `main.tex` en UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Recherchez les paquets et polices disponibles dans l’[environnement de rendu](/app/environment/). La liste est établie à partir du conteneur du serveur lors du déploiement et sert également aux recherches dans Remote MCP. S’il manque un paquet, transmettez à l’administrateur le message correspondant de `compile.log`.

- **Paquets et classes** — `\documentclass{article}`, `\usepackage{tikz}`
- **Polices** — `Harano Aji`

## Modèles et bibliographies par moteur {#エンジン別のテンプレートと書誌}

Commencez avec un fichier `main.tex` en UTF-8. Pour un document vide, l’éditeur propose les modèles `article` et `report`. Si vous choisissez pLaTeX ou upLaTeX, il propose aussi le modèle japonais `jsarticle`. La classe LuaLaTeX `ltjsarticle` présentée ci-dessus nécessite un environnement avec la collection japonaise.

| Moteur | Exemple de classe de document | Exemple de configuration des polices | Bibliographie BibTeX classique | Bibliographie Biber avec `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` ou `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Tables de polices de l’environnement japonais | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Tables de polices de l’environnement japonais | pBibTeX, `jplain` | Biber |

pLaTeX et upLaTeX nécessitent la collection japonaise. `fontspec` fonctionne avec LuaLaTeX et XeLaTeX. Les exemples du tableau sont testés en UTF-8. Pour modifier des fichiers Shift_JIS ou EUC-JP dans l’éditeur, consultez [la préparation d’une copie en UTF-8](/fr/docs/web/#ブラウザーで文書を編集する).

Le document détermine la façon dont sa bibliographie est traitée. Une bibliographie classique utilise `\bibliographystyle{plain}` (`jplain` dans les exemples japonais) et `\bibliography{references}`. Pour Biber, placez `\usepackage[backend=biber]{biblatex}` et `\addbibresource{references.bib}` dans le préambule et `\printbibliography` dans le corps du texte. Dans les deux cas, il faut `\cite{sample}` et un fichier `.bib` contenant l’entrée correspondante. Les combinaisons du tableau sont les exemples représentatifs pour lesquels la CI de l’image du moteur de rendu vérifie la résolution des citations et de la bibliographie.

## Projets et révisions enregistrés {#保存projectと改訂}

Avant de relancer la conversion, vérifiez dans le menu de la révision les noms de fichiers, les versions et les identifiants des polices enregistrées. Dépliez les polices supplémentaires dans l’historique des conversions ou la vérification des polices. Si la même fiche est accessible, la famille et le style s’affichent aussi. Les versions actuelles ne remplacent jamais les versions non vérifiées.

Les documents convertis dans l’application web (`/app/`) sont enregistrés dans des projets.

- **Enregistrement automatique des révisions.** Chaque nouvelle combinaison du contenu, du document principal, du moteur et des formats de sortie est enregistrée comme révision du projet. Les révisions antérieures restent dans l’historique. Un changement de polices ou de profil de rédaction crée aussi une révision.
- **Reconvertir une ancienne révision.** Cliquez sur **Convertir à nouveau** pour utiliser le document et le moteur enregistrés. Si vous changez ici le format de sortie, le résultat rejoint l’historique des conversions de la même révision.
- **Partage et suppression.** L’application web, la CLI, l’API HTTP et MCP partagent les projets et révisions de l’utilisateur. La suppression d’un projet masque son enregistrement. Les entrées et sorties existantes sont nettoyées selon leur durée de conservation. Pour les effacer intégralement et immédiatement, contactez l’administrateur. Les sources référencées par des révisions actives comptent dans le quota de l’utilisateur. Consultez [Partage et conservation](/fr/docs/reference/#保存プロジェクトの共有-保持). Après la suppression, les ZIP des sources des versions seront inaccessibles. Enregistrez ceux dont vous avez besoin avant de supprimer le projet.

Le menu de la révision (…) affiche les conversions et permet de choisir la version finale. Supprimer le projet efface son brouillon. Le ZIP de la dernière révision exclut les modifications non enregistrées.

**[Stockage et nettoyage des révisions](/app/storage/)**

Si nécessaire, choisissez un projet et supprimez ses anciennes révisions. Suppression immédiate et définitive. L’espace sera libéré après expiration et fin de la protection des sauvegardes.

### Modifier la conservation des résultats {#project-output-retention}

**Supprimer les résultats non protégés** — Confirmez dans les 15 minutes. Seuls les résultats à supprimer sur cette page deviennent immédiatement indisponibles. Le nettoyage pourra libérer de l’espace plus tard. Chaque page indique jusqu’à quand vous pouvez appliquer les modifications. L’échéance de conservation de chaque résultat est indiquée séparément.

**Page suivante sans supprimer** laisse cette page intacte. Le bouton de suppression indique le nombre de résultats à supprimer sur cette page uniquement. Après confirmation, vérifiez le nombre de résultats supprimés. Si une autre page est disponible, choisissez **Examiner les autres résultats**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` fixe la durée des nouvelles tâches. `inherit` rétablit la valeur par défaut actuelle. Avec `target`, vérifiez `plan.job` avant de modifier une tâche. Réduire la durée peut entraîner une expiration immédiate.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Le mode vaut pour les nouvelles tâches. Les résultats déjà protégés le restent jusqu’à leur libération. La version finale reste dans tous les modes. Un échec ou un succès partiel ne remplace pas le dernier succès. Seuls les résultats conservés sont sauvegardés. Journaux et aperçus expirent séparément.

- `timed` — Durée limitée
- `final` — Version finale seule (par défaut)
- `latest` — Parmi les tâches réussies sous la même règle, la dernière acceptée est conservée. Une tâche plus ancienne qui finit plus tard garde son échéance initiale. `immediate=true` — À la réussite d’une tâche plus récente, la suppression du résultat précédent est programmée, sauf pour une version finale ou un PDF avec une revue enregistrée.
- `all` — Tous les succès
- `individual` — Activez `individual` avant `pin`. Vous pouvez utiliser `release` dans tous les modes.

Si l’administrateur bloque les nouvelles conservations à long terme, le mode actuel reste visible. Vous pouvez passer à `timed` ou `final` et lever les protections existantes.

Si le serveur ou le compte interdit la conservation illimitée, les résultats des nouveaux projets expirent quel que soit le réglage par défaut. Les résultats déjà conservés sans limite de durée le restent.

Vérifiez et expliquez les effets. Renvoyez avec `planHash` après confirmation. La levée de la protection peut entraîner une expiration immédiate. `release-all` retire toutes les protections supplémentaires. La version finale reste protégée.

`{"change":"release-all"}` — Avant de supprimer le projet, vérifiez les totaux de toutes les pages dans `plan.releaseAll`. Vous y trouverez le nombre de tâches (`count`), le volume en octets (`bytes`) et le nombre de tâches qui expirent aussitôt (`expireNow`). Le mode reste le même. Si la sélection change, relancez l’aperçu.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Version finale d’un projet {#project-final-version}

Le propriétaire peut marquer comme version finale une tâche terminée d’une révision enregistrée précise dont le PDF publié est encore valable. Tant que la tâche est sélectionnée, le PDF et les sorties SVG publiées sont conservés sans échéance. Les protections distinctes persistent si vous changez de version finale. Levez les deux protections avant de supprimer une tâche ou un projet ou de relancer le SVG.

Sur la page du projet de l’application web, choisissez **Définir comme version finale** dans l’historique des conversions ou **Retirer la version finale** pour retirer la sélection. Sans autre protection, les fichiers retrouvent leur échéance initiale et peuvent être supprimés immédiatement si elle est dépassée. Dans MCP, lisez la sélection avec `get_project_final_version` et modifiez-la avec `update_project_final_version`. Les modifications par Remote MCP direct et MCP public nécessitent `mcp:delete`. Un client IA doit expliquer l’effet et obtenir votre confirmation avant de remplacer ou de retirer la sélection.

Utilisez [`projects final`](/fr/docs/cli/#project-final-version) pour lire `selectionRevision`. Passez cette valeur à `projects mark-final` pour modifier la sélection, ou à [`projects unmark-final`](/fr/docs/cli/#project-final-version) pour la retirer. Vous pouvez omettre le jeton au premier marquage uniquement si la sélection n’a jamais changé.

Le propriétaire peut aussi utiliser `GET` et `PATCH` sur `/api/v1/projects/{projectId}/final-version` avec une clé API, ou sur `/app/api/v1/projects/{id}/final-version` avec une session navigateur. La clé API doit disposer de la portée `render:project:state:read` pour la lecture et de `render:project:state:write` pour les modifications. Pour un PATCH effectué avec une session navigateur, l’application Web exige sa propre origine dans l’en-tête `Origin` et le jeton CSRF dans l’en-tête `X-CSRF-Token`. Dans PATCH, envoyez la valeur lue comme `expectedSelectionRevision` (`null` si la sélection n’a jamais changé) et un `target` avec `revisionId` et `jobId`. Pour retirer la sélection, utilisez `target: null`. En cas de `409 FINAL_VERSION_CHANGED`, relisez la sélection.

### Accès aux tâches des projets partagés {#共有-project-の-job-アクセス}

Le tableau concerne les tâches ordinaires associées à une révision enregistrée. Le propriétaire du projet voit dans l’historique les tâches créées par chacun des quatre modes d’accès. Dans l’historique MCP et HTTP, `detailAccess: "different_connection"` signale une tâche dont les détails sont inaccessibles depuis la connexion actuelle. Les tâches et projets d’un autre utilisateur sont inaccessibles. La mention `available` ne dispense ni de l’autorisation requise pour l’opération ni des conditions liées à l’état de la tâche.

| Mode d’accès | Historique de la révision       | État de la tâche                                                                                    | Fichiers de sortie                   | Opérations sur les tâches existantes                                                                                                                                                         |
| ------------ | ------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web          | Propriétaire du projet connecté | Toutes les tâches de cet utilisateur                                                                | Toutes les tâches de cet utilisateur | Annuler ou supprimer ses propres tâches. Une relance exige des informations d’authentification actives pour le rendu de la tâche, y compris l’identité interne de Remote MCP le cas échéant. |
| Remote MCP   | `mcp:read`                      | `mcp:read` et le compte de service Remote MCP dédié à l’utilisateur                                 | Mêmes conditions que pour l’état     | Même compte de service avec `mcp:cancel` pour annuler, `mcp:delete` pour supprimer ou `mcp:render` pour relancer.                                                                            |
| Local MCP    | `render:read:own`               | Jeton de tâche renouvelé par une clé de la même chaîne de renouvellement que la clé d’origine de la tâche | Mêmes conditions que pour l’état     | Même chaîne de renouvellement. Un jeton de tâche renouvelé permet d’annuler ou de supprimer. La relance exige `render:create`.                                                                     |
| API HTTP     | `render:read:own`               | Jeton valide pour la tâche concernée                                                                | Mêmes conditions que pour l’état     | Un jeton valide permet d’annuler ou de supprimer la tâche. La relance exige `render:create` et une clé de la même chaîne de renouvellement que la clé d’origine de la tâche.                       |

Pour annuler ou supprimer une tâche avec un jeton renouvelé, la clé doit aussi avoir `render:create`.

Le renouvellement du jeton via HTTP exige `render:read:own` et une clé de la même chaîne de renouvellement que la clé d’origine de la tâche. Un jeton peut être délivré à la création d’une tâche avec `render:create`. Lors d’un renouvellement ordinaire de clé API après la mise en place du suivi des renouvellements, la clé de remplacement active hérite de l’accès dans les limites de ses autorisations. L’ancienne clé et ses jetons cessent de fonctionner. Les clés émises indépendamment pour le même compte de service peuvent consulter l’historique partagé avec l’autorisation de lecture et créer de nouvelles tâches à partir des révisions partagées avec l’autorisation de création. Les opérations sur les tâches existantes restent réservées à la chaîne de renouvellement d’origine. La révocation seule ne transfère aucun accès. Les renouvellements antérieurs à la mise en place du suivi ne transmettent aucun droit non plus.

L’état de la tâche et la durée de conservation des fichiers de sortie restent applicables. Les aperçus de brouillon suivent des règles de lecture distinctes.

### Modifier dans le navigateur {#ブラウザーで編集する}

Ouvrez un projet enregistré et choisissez **Modifier le TeX**. Les modifications sont enregistrées dans le brouillon. Lorsque vous cessez la saisie, la compilation démarre et actualise le PDF si elle réussit. En cas d’échec de l’aperçu, le dernier PDF disponible et la version du brouillon correspondante restent consultables.

Un nouveau projet s’ouvre avec un fichier `main.tex` vide. Tant que le document principal est vide, vous pouvez choisir un modèle. Sélectionnez **Modifier à partir de cette révision** pour reprendre une version enregistrée. Si un brouillon existe, confirmez son remplacement.

Pour compiler uniquement à la demande, désactivez **Compilation automatique** et cliquez sur **Compiler**. Choisissez **⋯** → **Enregistrer une version** → **Sorties de la version enregistrée** puis cliquez sur **Enregistrer une version** pour conserver le brouillon et ses réglages. Si vous souhaitez des SVG, ouvrez la révision enregistrée et cliquez sur **Convertir à nouveau**.
L’éditeur affiche l’état de la compilation et l’aperçu pendant votre travail.

## Fichiers exclus de l’envoi {#送信から除外されるもの}

- **Exclusions automatiques.** La CLI ignore `.git`, `node_modules`, `.n624-latex.json`, `.render` et les fichiers auxiliaires de LaTeX tels que `.aux`. Elle refuse les liens symboliques.
- **Fichiers non pris en charge.** Si un dossier contient des fichiers dont l’extension n’est pas admise, la CLI affiche le chemin et s’arrête. Pour garder dans le projet un fichier comme `README.md` sans l’envoyer, ajoutez dans `.latexrenderignore` à la racine une ligne contenant `README.md`. Le serveur vérifie les mêmes règles d’extension dans le ZIP.
- **Extensions prises en charge** (sans distinction de casse)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  Les fichiers `.bst` sont des styles bibliographiques BibTeX et peuvent se trouver dans des sous-dossiers. Si un style personnalisé utilise une extension absente de la liste, consultez l’administrateur avant de la changer.

## Limites {#制限}

- **Nombre de fichiers.** Jusqu’à 500.
- Un chemin compte au plus 10 éléments, fichier compris. Limitez chaque nom à 200 caractères et 255 octets UTF-8. Renommez les chemins qui ne diffèrent que par la casse ou la normalisation Unicode.
- **Tailles par défaut.** 20 Mio pour le ZIP, 100 Mio après extraction au total et 20 Mio par fichier.
- **Point d’entrée.** Chemin relatif d’un fichier `.tex` dans les sources. La valeur par défaut est `main.tex` à la racine.
- **Sécurité.** L’accès au shell depuis TeX (y compris `\write18`), l’exécution de commandes externes et les connexions au réseau extérieur sont désactivés. Les fonctions qui lancent des programmes externes sont indisponibles.
- **Ressources.** L’administrateur fixe les limites de temps, de stockage par utilisateur et de conservation des résultats.
