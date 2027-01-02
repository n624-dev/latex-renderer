---
slug: cli
category: CLI
title: Convertir des documents et télécharger les résultats avec la CLI
description: Compilez du TeX dans un terminal et téléchargez le PDF, les journaux et les aperçus.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "07b5617307a1"
translatedFrom: "97c9b3fde5e1"
---

Dans le dossier contenant `main.tex`, exécutez `n624-latex main.tex` pour y enregistrer le PDF. Pour une première utilisation, [installez la CLI](/fr/docs/client/) et configurez la connexion.

Pour lire l’aide dans la langue du terminal, lancez `n624-latex render --help` ou `n624-latex admin --help`. Sur le serveur, utilisez `sudo n624-latex server config --help --format text`. La configuration du serveur renvoie du JSON par défaut. Dans les scripts, ajoutez `--json` aux commandes de documents et d’administration.

Dans un terminal, lancez `n624-latex` sans argument ou utilisez `n624-latex menu` (`latex-render menu`). Entrez un numéro. Échap revient au menu précédent. Ctrl+C ou la fin de la saisie ferme le menu. La connexion choisie ne vaut que pour cette session. Appuyez sur Entrée pour refuser la suppression ou le remplacement. Le menu ne s’ouvre pas avec `--json` ou si l’entrée ou la sortie est redirigée.

Dans le terminal, omettez l’ID pour `n624-latex jobs download` ou `n624-latex admin api-keys rotate`. Déplacez `>` avec les flèches et appuyez sur Entrée ou tapez un numéro. Vérifiez le nom avant toute suppression ou rotation.

Dans la CLI d’administration, `api-keys get` affiche toutes les clés, `revoke` inclut les clés expirées non révoquées et `rotate` affiche uniquement les clés actives. Si la liste et les détails renvoient le code 403, vérifiez l’ID saisi avant de confirmer la modification. Avant d’accepter une demande de connexion, vérifiez le nom, l’adresse e-mail et le fournisseur. Si la personne ne peut pas être identifiée, l’approbation est bloquée. En cas de liaison, vérifiez aussi le nom et l’adresse du compte existant.

Avant toute approbation ou tout refus, la CLI compare les détails de la demande sélectionnée à la liste. Vérifiez le fournisseur de connexion et l’identifiant chez ce fournisseur. Pour approuver, vérifiez si le compte sera créé ou associé, contrôlez le rôle et tapez y en minuscule.

Choisissez un Project, une révision, un Job ou une Source dans la liste. **Voir la suite** ouvre la page suivante. Filtrez les tâches du compte par état, y compris les rendus ponctuels. Les aperçus de brouillons sont exclus. Sélectionnez une Source pour voir ses fichiers. Le dernier élément choisi ou créé apparaît en tête jusqu’au changement de connexion.

Le menu permet d’ajouter les fichiers manquants ou de continuer. Si un fichier manque, `--check-files` arrête la conversion avant l’envoi. Répétez `--add-file` pour chaque chemin indiqué. Seule la copie envoyée change.

Vérifiez la suppression ou les intégrations dans le menu d’installation avant de confirmer. Les connexions, clés et compétences sont conservées par défaut.

Le menu affiche et utilise la version actuelle pour modifier le brouillon ou les exigences. En cas de conflit, comparez et fusionnez les deux copies avant de réessayer. Après un rendu ou un essai, vérifiez le statut et téléchargez les résultats ou consultez l’erreur. Pour le nettoyage, sélectionnez les révisions et vérifiez ce qui sera supprimé ou conservé.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Authentification {#認証}

Ouvrez l’interface de configuration dans un navigateur pour enregistrer la clé d’API.

```sh
n624-latex setup --gui
```

Si vous ne pouvez pas ouvrir de navigateur, par exemple en SSH, enregistrez la clé via l’**entrée standard** pour éviter qu’elle apparaisse dans les arguments de la commande. Sous Bash ou Zsh, exécutez la première ligne, collez la clé, appuyez sur Entrée et exécutez les lignes suivantes.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Sous Windows, vous pouvez aussi utiliser la [saisie masquée du programme d’installation](/fr/docs/windows/#インストール).

Les commandes suivantes vérifient si une clé est enregistrée puis permettent de la supprimer.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` affiche l’origine effective de la connexion et la source de l’identifiant : le nom d’un profil enregistré, la variable d’environnement `LATEX_RENDER_API_KEY` ou aucune source. Avec `--json`, consultez les champs `origin` et `credentialSource`.

- Si vous n’avez pas choisi explicitement une connexion, `LATEX_RENDER_API_KEY` prime sur la clé enregistrée.
- `logout` supprime le profil sélectionné et affiche le chemin de l’ancien fichier d’identifiants s’il existe encore (JSON: `legacyCredentialPath`). En cas de succès, `removed` vaut toujours true. `profileRemoved` et `legacyRemoved` indiquent les suppressions effectuées.
- `n624-latex auth logout --remove-legacy` supprime aussi ce fichier, même sans profil. Les autres profils conservent leurs copies. Le serveur MCP local vérifie les identifiants à chaque appel. Les opérations en cours peuvent aboutir. Au besoin, désactivez séparément la variable d’environnement ou révoquez la clé sur le serveur.

### Choisir le serveur {#接続先サーバー}

Lancez **`n624-latex connection`** pour gérer les connexions depuis un menu dans le terminal.

1. Ajoutez une connexion en indiquant un nom, l’URL HTTPS de votre serveur et une clé d’API émise par ce serveur. La clé reste masquée pendant la saisie.
2. Si vous avez plusieurs connexions, définissez la plus utilisée par défaut.

`n624-latex main.tex` utilise la connexion par défaut. Avec `n624-latex --profile work main.tex`, vous en choisissez une autre pour une seule commande. Pour Local MCP, définissez `LATEX_RENDER_PROFILE=work` dans son environnement de lancement.

Pour réutiliser une clé enregistrée par une ancienne version, choisissez **Import saved key** et confirmez le serveur auquel elle appartient. Pour l’automatisation, lancez `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Une clé enregistrée n’est utilisée qu’avec le serveur confirmé.

Pour enregistrer un serveur sans interaction, transmettez la clé sur l’entrée standard.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

En CI, vous pouvez définir ensemble `LATEX_RENDER_BASE_URL` et `LATEX_RENDER_API_KEY`. Si vous choisissez explicitement une connexion, sa clé enregistrée est utilisée.

## Configuration et diagnostic {#セットアップと診断}

Ouvrez les paramètres de connexion et d’intégration avec `n624-latex setup`. En cas d’échec de connexion, commencez par vérifier l’état avec les commandes suivantes. Si `n624-latex` est introuvable, consultez [Installation et PATH](/fr/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` inspecte en lecture seule l’installation et les identifiants sans afficher la valeur de la clé d’API. Si un problème est détecté, le code de sortie est `2`.

| Installation | Mise à jour et réparation |
| --- | --- |
| APT | [Mettez à jour avec APT](/fr/docs/client/#apt-版の更新) ou [réinstallez](/fr/docs/client/#状態確認と修復) les paquets endommagés. [Inscrivez Local MCP manuellement](/fr/docs/mcp/#local-mcpの登録). |
| Homebrew | [Mettez à jour avec Homebrew](/fr/docs/client/#homebrew-版の更新) ou [réinstallez](/fr/docs/client/#状態確認と修復) les paquets endommagés. Configurez les intégrations IA avec `n624-latex setup`. |
| Programme d’installation à télécharger | [Mettez à jour depuis la configuration](/fr/docs/client/#配布インストーラー版の更新). Réparez les intégrations et lanceurs gérés avec `n624-latex setup repair`. |

Pour désinstaller, suivez les [instructions correspondant à votre méthode](/fr/docs/client/#アンインストール). L’interface de configuration est locale et se ferme à la fin de la CLI.

## Rendu {#レンダリング}

### Convertir directement un fichier TeX {#tex-ファイルを直接変換する}

Indiquez le fichier `.tex` du dossier de projet pour produire le PDF. Les images, la bibliographie et les fichiers `.sty` locaux peuvent être référencés par des chemins relatifs.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Si vous omettez `-o`, un PDF portant le même nom de base, par exemple `main.pdf`, est enregistré dans le dossier où vous avez exécuté la commande.
- En cas d’erreur LaTeX, le fichier, la ligne et l’identifiant de tâche sont affichés s’ils ont pu être identifiés. Le dernier PDF enregistré avec succès est conservé si la compilation ou le téléchargement échoue.

#### Choisir le moteur LaTeX {#latex-のエンジンを選ぶ}

Pour utiliser XeLaTeX, indiquez le nom du moteur avant le fichier.

```sh
n624-latex xelatex main.tex
```

Si vous omettez le moteur, la CLI recherche au début du document `% !TeX program = xelatex` ou
`% !TEX TS-program = xelatex`. En l’absence de directive, elle consulte
`.n624-latex.json` à la racine du projet. Vous pouvez partager ce fichier
dans Git pour utiliser le même moteur sur plusieurs machines.

```json
{"engine":"xelatex"}
```

En l’absence d’indication, LuaLaTeX est utilisé. Pour pLaTeX et upLaTeX,
l’environnement d’exécution du serveur doit inclure la collection japonaise.

| Moteur | Points à vérifier lors d’une migration |
| --- | --- |
| LuaLaTeX | Vérifiez la configuration des documents qui utilisent `fontspec` ou LuaTeX-ja. |
| pdfLaTeX | `fontspec` n’est pas pris en charge. Utilisez la configuration de polices pour pdfLaTeX. |
| XeLaTeX | `fontspec` est pris en charge. Vérifiez la présence de paquets réservés à LuaTeX. |
| pLaTeX / upLaTeX | Utilisez une classe de document japonaise adaptée au moteur. Pour `jsarticle` avec upLaTeX, indiquez l’option de classe `uplatex`. |

Le traitement bibliographique dépend des paquets et des réglages du document. Incluez les fichiers `.bib` et vos fichiers `.bst` personnalisés. Les documents BibTeX sous pLaTeX et upLaTeX utilisent respectivement pBibTeX et upBibTeX. Consultez l’[environnement de rendu](/app/environment/) pour les vérifications de PDF et de SVG.

### Convertir un ZIP ou demander plusieurs sorties {#zip-複数の出力を指定する}

Utilisez la sous-commande `render` pour convertir un ZIP ou télécharger l’ensemble des sorties, y compris les journaux, aperçus et SVG.

Utilisez `--engine xelatex` avec `render` ou `projects save`. Le moteur par défaut est LuaLaTeX. `projects render` utilise le moteur enregistré dans l’environnement actuel. `jobs get` affiche `runtimeDigest` et, en cas de changement, `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Exemples**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Le chemin par défaut est le dossier actuel et la valeur par défaut de `--entrypoint` est `main.tex`. La CLI prépare un jeu de sources de 500 fichiers au plus et attend la fin de la tâche. Le point d’entrée peut être le chemin relatif d’un fichier `.tex`. Le serveur vérifie la sûreté du chemin et l’existence du fichier.
- Avec `--svg`, les expressions mathématiques les plus externes et les schémas TikZ de premier niveau sont également extraits sous forme de SVG distincts. En l’absence de formules ou de diagrammes à extraire, la conversion réussit et la sortie SVG contient uniquement `manifest.json`.

### Réutiliser les sources de plusieurs documents {#同じ入力から複数の文書を作る-source-の再利用}

Si un dossier ou un ZIP comprend plusieurs documents principaux, envoyez les sources une seule fois avec `source upload` et réutilisez leur identifiant. Utilisez un dossier de sortie (`--output`) différent par tâche.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Vous pouvez aussi consulter la date d’expiration de sources envoyées, afficher leurs fichiers et enregistrer le ZIP d’origine ou un seul fichier. Si un fichier du même nom existe déjà, la commande s’arrête sans le remplacer. Pour une révision d’un projet enregistré, utilisez `projects source`.

Recherchez par partie du chemin, nom ou ID du projet ou date de création (UTC). Vous pouvez combiner ces filtres. Gardez les filtres et utilisez `nextCursor` même si la page est vide.

Au lieu de `--date`, indiquez deux dates et heures UTC, de `--created-from` inclus à `--created-before` exclu.

`skippedFileNameCount` — Chaque page indique combien de sources la recherche par nom a ignorées faute de liste de fichiers.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Nettoyage de la destination, exclusions et doublons
>
> - Utilisez un dossier réservé aux résultats. Le client vérifie la destination avant le transfert ou l’envoi de la tâche, puis à l’enregistrement. Il copie le contenu des autres fichiers et remplace tout le dossier. Les inodes changent, pensez donc à relancer la surveillance des fichiers. Les fichiers ayant plusieurs liens physiques sont refusés. Sous POSIX, les nouveaux dossiers ont les permissions 0700. Le client rétablit les horodatages des fichiers si le système le permet, avec une éventuelle perte de précision.
> - **Nettoyage des sorties précédentes.** Si vous téléchargez à nouveau les résultats de la même tâche, la CLI conserve les fichiers locaux que le serveur ne répertorie plus. Si tous les résultats d’une tâche réussie ont expiré, la commande se termine avec le code `1` sans modifier les fichiers. Pour une autre tâche, seuls les fichiers générés figurant dans le précédent `job.json` et absents du nouveau résultat sont supprimés.
> - **Contrôle de la destination.** Les chemins contenant des liens symboliques sont refusés. Sous POSIX, le propriétaire et les permissions d’écriture du groupe et des autres utilisateurs sont également contrôlés. Sous Windows, les bits de mode POSIX ne sont pas vérifiés.
> - **Exclusion du dossier de sortie.** Si `--output` désigne un sous-dossier du projet, seul ce dossier est exclu du ZIP suivant. Les dossiers de nom similaire restent inclus. La racine du projet ne peut pas servir de destination.
> - **Envois en double.** Si le serveur conserve un ZIP valide du même propriétaire avec le même SHA-256, il renvoie `uploadRequired: false` et évite le transfert. Seul ce propriétaire peut utiliser l’identifiant des sources pour d’autres tâches.

## Projets et révisions enregistrés {#保存projectと改訂}

La CLI permet de gérer et de recompiler les projets et révisions du serveur. Le web, l’API, MCP et les autres clés du même utilisateur partagent ces projets. Les opérations temporaires `render` et `source upload` ne nécessitent pas d’enregistrer un projet.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Sans réponse, relancez `projects create` dans les 24 heures avec le même nom et la même clé `--idempotency-key`. Si vous omettez la clé, la CLI la génère et l’affiche en cas d’erreur de connexion.
- **`save`** prépare un dossier ou un ZIP comme jeu de sources et enregistre une révision immuable dans le projet. Avec `--svg`, les formats de sortie initiaux de la révision sont PDF et SVG.
- **`render`** crée une tâche à partir d’une révision enregistrée. Seul `--svg` remplace les paramètres de sortie. Si la réponse à l’envoi est perdue, répétez la commande dans les 24 heures avec les mêmes options et la valeur `--idempotency-key` indiquée dans l’erreur. Utilisez une nouvelle clé pour demander une autre tâche.
- **`list`, `get` et `jobs`** acceptent `--cursor` pour obtenir la page suivante.
- **`delete`** masque le projet dans la liste. Les tâches existantes ne sont pas supprimées immédiatement. Après la suppression, les ZIP des sources des versions seront inaccessibles. Enregistrez ceux dont vous avez besoin avant de supprimer le projet.

### Brouillon partagé {#cli-draft}

Utilisez la version de `show`. Téléchargez le texte UTF-8 dans un nouveau fichier, modifiez-le puis envoyez chaque chemin du brouillon avec son fichier local. Utilisez la version renvoyée pour prévisualiser ou enregistrer. En cas de conflit, téléchargez une autre copie et fusionnez les deux.

`draft show` — Pour paginer la liste des fichiers du brouillon, indiquez `--page-size` (1 à 50). Passez `nextCursor` dans `--cursor` jusqu’à ce que `nextCursor` vaille `null`. En cas de `DRAFT_VERSION_CONFLICT`, ignorez les pages précédentes et recommencez sans `--cursor`.

`draft put` — Jusqu’à 100 fichiers par envoi, 1 MiB chacun et 4 MiB au total.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Exigences du document {#cli-requirements}

Pour `edit`, fournissez le tableau `conditions.entries` complet et sa version (0 si absente). Pour `check`, fournissez une demande de vérification de l’environnement.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Fonctions, paquets et polices du moteur {#cli-renderer}

Les résultats marqués `not_checked` ne sont pas vérifiés. La recherche d’extensions peut aussi inclure des noms de distributions et des fichiers auxiliaires.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Modifier la conservation des résultats {#project-output-retention}

`cleanup` — Supprimer les résultats non protégés. Confirmez chaque page dans les 15 minutes. Les résultats protégés sont conservés. Les autres deviennent immédiatement indisponibles. Le nettoyage libère de l’espace plus tard.

`hours` fixe la durée des nouvelles tâches. `inherit` rétablit la valeur par défaut actuelle. Avec `target`, vérifiez `plan.job` avant de modifier une tâche. Réduire la durée peut entraîner une expiration immédiate.

[Voir la conservation des résultats du projet](/fr/docs/projects/#project-output-retention). Vérifiez et expliquez les effets. Renvoyez avec `--plan-hash` après confirmation. La levée de la protection peut entraîner une expiration immédiate. `release-all` retire toutes les protections supplémentaires. La version finale reste protégée. Activez `individual` avant `pin`. Vous pouvez utiliser `release` dans tous les modes.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Version finale d’un projet {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Version finale d’un projet](/fr/docs/projects/#project-final-version)

### Vérifier le stockage et nettoyer les révisions {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

Dans le terminal, omettez `--plan-hash` pour `cleanup` ou `set-retention`. Vérifiez le nouveau plan et tapez y pour l’appliquer. Avec `--plan-hash`, indiquez les identifiants du projet et de toutes les cibles. Dans le menu, choisissez un nettoyage demandé pendant cette session. Sinon, indiquez le `planHash` initial.

- **`storage`** affiche la taille des sources, des résultats et des réservations, les révisions, brouillons et tâches qui utilisent chaque source, ainsi que la limite de votre compte. L’occupation réelle du disque n’est pas mesurée.
- **`plan-cleanup`** vérifie seulement les révisions choisies et ne supprime rien. Une révision dont `reasons` est vide peut être supprimée. `estimatedSourceBytes` indique l’espace libérable plus tard. `sharedSourceBytes` reste occupé, car d’autres révisions, brouillons ou tâches utilisent les mêmes sources.
- **Révisions conservées.** Il est impossible de supprimer la dernière révision, la révision adoptée, celles protégées par `protect`, celles dont une vérification du PDF est enregistrée, la révision de départ d’un brouillon et celles encore liées à l’historique des tâches.
- **`cleanup`** exige les mêmes révisions que le plan et son `planHash`. Si les références ou la protection ont changé depuis, rien n’est supprimé et les motifs s’affichent. L’espace est libéré à la fin de la durée de conservation et de la protection des sauvegardes. `cleanup-status` affiche le résultat pendant 24 heures.
- **Autorisations.** La consultation et le plan exigent `render:project:read`, `cleanup` exige `render:project:delete` et la modification de la protection exige `render:create`.

## Opérations sur les tâches {#ジョブ操作}

Le menu Jobs affiche les détails de production. Pour comparer des PDF, laissez un champ SHA-256 vide pour lire sa valeur dans le manifeste. La commande exige les deux empreintes.

`jobs list` nécessite `render:read:own`. Utilisez `--cursor <nextCursor>` pour la page suivante. Fixez `--page-size` entre 1 et 100 (50 par défaut).

Après le nettoyage automatique, les tâches restent dans l’historique jusqu’à l’expiration de leur fiche. Si `status` et `detailAccess` valent `expired`, les détails sont indisponibles.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Consultez les entrées, les conditions et les mesures par étape. Utilisez `--limit` puis passez `page.nextOffset` à `--offset` pour la page suivante. Avec `render:pdf:inspect`, vous pouvez aussi lire les messages qpdf enregistrés. Le PDF peut s’ouvrir même si le contrôle de la structure échoue. Après `projects render` ou `jobs retry`, utilisez `jobs manifest <jobId>` sur la même connexion avec l’identifiant de tâche reçu. `fontEvidence.pinned` indique les versions et identifiants fixés. Si le serveur renvoie ces données à l’acceptation, la CLI les affiche automatiquement sur la sortie d’erreur du terminal ou dans le résultat du menu, sans autre requête. La sélection ne prouve pas que le PDF utilise ces polices.
  - **Vérification de la structure du PDF**
    - `passed` — Réussie
    - `failed` — Échec
    - `requires_review` — À vérifier
    - `not_checked` — Impossible de vérifier la structure du PDF. Avant la version 8, une erreur de lecture pouvait être signalée comme un échec du contrôle. Demandez un nouveau rapport.
- `jobs compare` (`render:pdf:inspect`) — Demandez d’abord une inspection par PDF et attendez les deux rapports. Comparez les deux rapports avec les identifiants des tâches et les SHA-256 des PDF. Vérifiez séparément les métadonnées, le texte et les images des pages. Une empreinte seule ne garantit pas la reproductibilité. Le PDF et le SVG peuvent différer.
  Les noms, l’incorporation et les sous-ensembles des polices du PDF sont comparés séparément des versions enregistrées fixées pour chaque tâche. Aucune nouvelle inspection ne démarre. Les données absentes ou partielles sont ignorées.

- **Téléchargement et attente.** Ces commandes utilisent la clé d’API pour renouveler un jeton de courte durée. `jobs download` attend la fin de la tâche avant de remplacer les fichiers enregistrés. En cas d’échec ou d’interruption de l’attente, les fichiers précédents sont conservés. `delete` s’applique uniquement aux tâches terminées.
- **Enregistrer aussi les sources.** `jobs download --include-source` enregistre le ZIP d’origine des sources sous le nom `<sourceId>.zip` avec les résultats. Si les sources ne sont pas disponibles, la commande en indique la raison et n’enregistre rien.
- **`--bundle`** — Enregistrer la source originale et les résultats dans un seul ZIP. `manifest.json` indique la tâche, le moteur, les horaires, les conditions de production, les tailles, les empreintes SHA-256 et les raisons des omissions. `source.zip` reste intact.
  Pour un projet enregistré, le ZIP contient le `source.zip` de la révision utilisée pour la tâche. Le téléchargement de cette révision nécessite aussi `render:project:read`. Pour un brouillon, `omitted` indique `unsaved_draft` et la marche à suivre. Si cette version est encore la version actuelle, enregistrez-la comme révision et téléchargez-la.
- **Relancer toute la tâche.** `jobs retry` met en file d’attente une nouvelle tâche avec les sources, le fichier principal, le moteur et les sorties de la tâche terminée. Les sources doivent être encore conservées et la clé de rendu active de la tâche (y compris la clé renouvelée) doit avoir l’autorisation `render:create`. En répétant dans les 24 heures le même identifiant de tâche et le même `--idempotency-key`, vous retrouvez la même nouvelle tâche. Une clé contient de 16 à 200 lettres ASCII, chiffres, `.`, `_`, `:` ou `-` et commence par une lettre ou un chiffre. Si vous l’omettez, la CLI en génère une et l’indique dans l’erreur lorsqu’elle ne peut pas confirmer l’envoi. Avec `--json`, le résultat contient `jobId`, `retryOfJobId` et le `status` actuel. Le code de sortie `0` indique une acceptation ou une répétition réussie, `1` une erreur de la CLI ou de l’API et `130` un Ctrl+C pendant l’envoi. Vérifiez la fin avec `jobs get` et le nouvel identifiant.
- **Délai maximal.** L’envoi, le rendu et le téléchargement partagent un délai de 30 minutes. Le serveur peut continuer à traiter une tâche acceptée après ce délai. Reprenez avec le même identifiant au moyen de `jobs get` ou `jobs download`.
- **Obtenir davantage d’aperçus PNG.** Initialement, seule la première page est générée. Le téléchargement normal récupère les PNG déjà produits. Utilisez par exemple `--preview-page 2 5` pour générer ces pages, vérifier leur taille et leur SHA-256 et les enregistrer. Le PDF n’est pas recompilé et sa conservation n’est pas prolongée.
- **Télécharger le PDF en avance et relancer les SVG.** Pour une tâche PDF et SVG, utilisez `--pdf-only` pour obtenir le PDF sans attendre les SVG. Si seule l’extraction SVG échoue, le PDF est conservé et la réussite est partielle. `retry-svg` relance uniquement l’extraction. Huit tentatives sont admises, première comprise, sans prolongation de la conservation. Si l’environnement d’exécution a changé, créez une autre tâche. Consultez [Disponibilité anticipée du PDF et nouvelle tentative SVG](/fr/docs/api/#pdfの先行公開とsvgの再試行).
- **Nouvelles tentatives après un problème réseau.** Les erreurs transitoires de consultation de l’état donnent lieu à de nouvelles tentatives. Les erreurs d’authentification et de permission sont renvoyées immédiatement. Si la CLI cesse d’attendre, le serveur peut poursuivre la tâche. Consultez le même `<jobId>` avant d’en créer une autre. Voir [Attente et nouvelles tentatives de la CLI](/fr/docs/reference/#cliの待機と再試行).

## Fichiers de sortie {#成果物}

Pour télécharger le PDF en avance, choisir les pages PNG ou relancer les SVG, consultez [Obtenir les PDF, PNG et SVG](/fr/docs/outputs/).

| Chemin | Contenu |
| --- | --- |
| `.render/result.pdf` | PDF généré avec succès |
| `.render/compile.log` | Journal de la compilation LaTeX |
| `.render/errors.json` | Erreurs et avertissements de toutes les passes. Les avertissements précédents sont comptés séparément. |
| `.render/job.json` | État final de la tâche |
| `.render/previews/page-N.png` | Aperçus, jusqu’à 100 pages |
| `.render/svg/manifest.json` | Correspondance entre SVG, positions dans les sources et coordonnées du PDF |
| `.render/svg/objects/*.svg` | SVG distinct pour chaque expression mathématique ou schéma TikZ |

## Sortie JSON {#json出力}

Ajoutez `--json` à une commande pour écrire un seul objet JSON sur la sortie standard sans messages d’avancement. Il utilise le même résultat de `client-core` que l’affichage ordinaire et exclut les clés d’API et les jetons de courte durée.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Consultez le [format JSON de la CLI](/fr/docs/reference/#cliのjson形式) pour les schémas de réussite et d’erreur et les codes de sortie.

## Polices supplémentaires {#追加フォント}

Les polices envoyées sont privées. Seuls les administrateurs peuvent partager les leurs. Les autres utilisateurs peuvent lire l’original via TeX. Ne partagez que si la redistribution est autorisée.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Sélectionnez par ID. Répétez pour en ajouter. Les polices supplémentaires exigent LuaLaTeX ou XeLaTeX. Sélectionnez au plus 16 polices (64 MiB).

Une famille peut avoir des fichiers Regular et Bold séparés. Utilisez des noms de fichiers et de styles distincts. La graisse, l’inclinaison ou la largeur doit différer. Sélectionnez une police variable seule dans sa famille.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Lister et consulter les polices
- `render:fonts:write` — Envoyer, désactiver et supprimer des polices
- `render:fonts:share` — Partager avec tous (administrateurs uniquement)

- Vérifier les polices requises (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnostic en lecture seule d’une source ou révision — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Avec `--diagnosis`, indiquez un seul échantillon de 1 à 32 unités de code UTF-16. Seuls les caractères isolés sont vérifiés si une seule variante est identifiée dans le Runtime. Les caractères non vérifiés peuvent être disponibles.
  - `tex_environment` — Demandez à l’administrateur de vérifier les paquets TeX et la prise en charge des langues, puis réessayez.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Administrateurs uniquement (`render:fonts:write` + `render:fonts:share`)
  - Exporter un lot de polices — `fonts export pack.bin <id> [ids...]`
  - Importer un lot de polices — `fonts import pack.bin`
  - Vérifier le stockage des polices — `fonts diagnose` → `plan`
  - Nettoyer les envois expirés — `fonts diagnose --repair <plan>`

Vérifiez que la licence autorise l’utilisation sur le serveur, l’incorporation et le partage. Envoyez un fichier à la fois, sans archive.

Utilisez LuaLaTeX pour les polices variables. Les polices couleur ne sont pas prises en charge. `fonts show <id>` → `engines`.

## Journal d’audit {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` affiche les échecs, refus et délais dépassés compris. Le JSON conserve chaque événement et ajoute `outcome`.

Avec une clé de propriétaire permettant de lire le journal d’audit et l’état du système, la sortie texte peut signaler que le volume de données a augmenté pendant une sauvegarde en échec.
