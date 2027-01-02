---
slug: api
category: API
title: API publique
description: Envoyez un ZIP par HTTP, suivez l’état de la conversion et téléchargez le PDF.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "3390e13994a4"
translatedFrom: "ce91cc588729"
---

## Déroulement d’une conversion {#利用の流れ}

Préparez une clé d’API de rendu (`lrk_...`) et un [ZIP compatible](/fr/docs/projects/#構成). Pour essayer le parcours complet, consultez l’[exemple avec curl](#curlの例).

1. **Réservez les sources.** Calculez la taille du ZIP en octets et son SHA-256. Réservez le jeu de sources (Source) avec `POST /api/v1/source-tickets`.
2. **Envoyez le ZIP.** Uniquement si `uploadRequired` vaut `true`, utilisez l’URL renvoyée et le `uploadTicket` de courte durée pour transmettre le ZIP avec `PUT`. Si un ZIP identique et valide du même utilisateur existe déjà, il est réutilisé.
3. **Créez la tâche.** Indiquez le `sourceId` préparé et le chemin relatif du document principal (`entrypoint`) dans `POST /api/v1/render-tickets`. Pour une conversion ponctuelle, vous pouvez aussi utiliser l’[ancien parcours](#ジョブ作成) qui regroupe les étapes 1 à 3.
4. **Consultez l’état et téléchargez.** Utilisez le `jobTicket` de courte durée pour interroger `GET /api/v1/jobs/{jobId}` périodiquement et récupérer le PDF et les autres fichiers à la fin.

Les définitions OpenAPI couvrent les [réservations et la création des tâches (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) ainsi que les [envois et le téléchargement des résultats (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml).

## Authentification et portées {#認証とスコープ}

Transmettez tous les identifiants dans l’en-tête HTTP `Authorization: Bearer <TOKEN>`.

- **Clé d’API (`lrk_...`).** Sert à réserver des sources, créer des tâches, gérer des projets, réémettre des jetons de tâche (`job-tickets`) et relancer les SVG.
  - `render:create` permet de créer des tâches, de créer, renommer et supprimer des projets, d’enregistrer des révisions et de définir leur protection.
  - `render:read:own` permet de renouveler les jetons de courte durée pour ses propres tâches et de consulter les projets et l’historique.
  - `render:project:read` — Lire les fichiers, différences et ZIP Source des révisions enregistrées, consulter le stockage du projet et planifier le nettoyage des révisions. Sélectionnez-le explicitement lors de l’émission de la clé.
  - `render:project:state:read` — Lire les conditions du document, la révision adoptée et les relectures de PDF consignées.
  - `render:project:state:write` — Modifier les conditions du document, adopter une révision et consigner une relecture de PDF.
  - `render:project:delete` — Exécuter le nettoyage des révisions enregistrées.
  - `render:draft:read` — Lire les métadonnées et les fichiers du brouillon partagé.
  - `render:draft:write` — Ouvrir, modifier et enregistrer des brouillons partagés.
  - `render:pdf:inspect` — Demander et lire les inspections de PDF des tâches appartenant à cette clé.
  - `render:fonts:prepare` — Local MCP pourra récupérer et enregistrer uniquement les polices privées du titulaire de la clé. Si la case reste décochée, l’outil sera masqué dans la liste. L’outil exige aussi `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. La rotation, les mises à jour et la reconnexion ne l’ajoutent pas aux clés existantes. [Changements d’autorisations depuis v1.12.2 Stable](/fr/docs/updates/#permission-changes)
- **Jetons de courte durée (`uploadTicket` et `jobTicket`).** Servent à envoyer le ZIP, à consulter l’état, à annuler, à télécharger les fichiers ou à supprimer une tâche. Pour annuler ou supprimer une tâche avec un jeton renouvelé, la clé doit aussi avoir `render:create`.

Sélectionnez explicitement, lors de l’émission de la clé, les autorisations de lecture ou de modification de l’état du document et de nettoyage des révisions.

> [!WARNING]
> Gardez la clé d’API, `uploadTicket` et `jobTicket` hors des journaux, des paramètres de requête des URL et des ZIP d’entrée.

Lorsqu’une clé API est renouvelée dans l’administration, la nouvelle clé peut, pour les tâches existantes, renouveler les jetons, récupérer la réponse de création avec la même `Idempotency-Key` et relancer l’extraction SVG. L’ancienne clé et ses jetons expirent immédiatement. Les tâches en attente peuvent continuer si la nouvelle clé dispose de l’autorisation de rendu. Cela concerne les renouvellements effectués après la mise à niveau.

Les clés émises séparément reçoivent `404` pour ces opérations, même si elles appartiennent au même compte de service. Révoquez une clé compromise. Un utilisateur partage ses sources et projets enregistrés entre toutes ses clés et peut créer une nouvelle tâche à partir de sources partagées. Si une entrée de l’historique indique `detailAccess: "different_connection"`, ouvrez les détails avec la connexion à laquelle appartient la tâche.

## Points de terminaison de l’API {#apiエンドポイント}

| Méthode | Chemin | Usage |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | Historique des tâches (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Vérifier que la passerelle répond. Aucune authentification requise. HEAD ne renvoie aucun contenu. |
| `GET` | `/api/v1/source-tickets` | Lire les limites ZIP actuelles avec une clé API de rendu |
| `POST` | `/api/v1/source-tickets` | Réserver des sources ou réutiliser un ZIP du même utilisateur |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Envoyer et vérifier le ZIP d’entrée |
| `GET` | `/api/v1/sources/downloads/list` | Lister les sources de rendu ponctuel, de la plus récente à la plus ancienne (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Obtenir l’état, l’expiration et la liste des fichiers d’une source de rendu ponctuel |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Télécharger le ZIP d’origine d’une source de rendu ponctuel |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | Télécharger les octets d’origine d’un fichier indiqué par `path` |
| `POST` | `/api/v1/render-tickets` | Créer une tâche à partir de sources, relancer les SVG ou réserver un envoi pour une seule tâche |
| `POST` | `/api/v1/job-tickets/{jobId}` | Réémettre un `jobTicket` pour une tâche dont la clé est propriétaire |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Obtenir les résultats d’une tâche terminée dans un ZIP (avec la source si `includeSource=true`) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Envoyer le ZIP directement avec l’ancien parcours à tâche unique |
| `GET` | `/api/v1/jobs/{jobId}` | Obtenir l’état et les erreurs de la tâche |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Annuler une tâche en attente ou en cours |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | Obtenir un PDF, des journaux, des erreurs structurées ou un SVG |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | Obtenir un aperçu `page-N.png` (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Marquer pour suppression une tâche terminée |
| `GET` / `POST` | `/api/v1/projects` | Lister ou créer des projets enregistrés |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Consulter les détails et révisions, renommer ou supprimer le projet (masquer son enregistrement) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Obtenir les métadonnées et la liste des fichiers du brouillon partagé |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Lire du texte dans la version indiquée du brouillon |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Ouvrir un brouillon partagé |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Appliquer un lot de modifications à la version exacte du brouillon |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Générer ou réutiliser un aperçu PDF de la version indiquée |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Enregistrer un brouillon comme révision immuable |

### Environnement, polices et diagnostics {#api-environment}

Les résultats marqués `not_checked` ne sont pas vérifiés. La recherche d’extensions peut aussi inclure des noms de distributions et des fichiers auxiliaires.

| Méthode | Chemin | Usage |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | Lire l’environnement de rendu et les limites |
| `GET` | `/api/v1/environment/profiles` | Lire les profils de rédaction et leur état de vérification |
| `POST` | `/api/v1/environment/packages/check` | Vérifier si les paquets indiqués sont installés |
| `GET` | `/api/v1/environment/packages/search` | Rechercher des noms de paquets |
| `GET` | `/api/v1/fonts` | Lister les polices (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Vérifier les polices requises (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Importer un lot de polices (Administrateurs uniquement, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Exporter un lot de polices (Administrateurs uniquement, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Vérifier le stockage des polices (Administrateurs uniquement, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Envoyer une police (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Afficher les détails de la police (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Partager avec tous (administrateurs uniquement) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Désactiver une police (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Supprimer une police (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Vérifier si les polices indiquées sont installées |
| `GET` | `/api/v1/environment/fonts/search` | Rechercher des noms de polices |
| `POST` | `/api/v1/environment/requirements/check` | Comparer les besoins du document à la Runtime |
| `POST` | `/api/v1/environment/requirements/probe` | Mettre en file un petit document d’essai ou lire son résultat |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Mettre en file une nouvelle tâche avec les sources et réglages conservés d’une tâche terminée |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Lire une partie des diagnostics |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Lire le journal par position en octets ou numéro de ligne |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | Lire les identifiants des sources, de la Runtime et des sorties de la tâche |
| `POST` | `/api/v1/pdf-inspections/compare` | Comparer les résultats d’inspection de deux PDF |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Lire ou demander l’inspection du PDF indiqué |

Utilisez `Prefer: render-production-v1` pour obtenir les détails d’exécution ou `Prefer: render-production-v2` pour inclure aussi les informations sur les polices. Les anciens serveurs peuvent ignorer une préférence non prise en charge et renvoyer HTTP 200. Si, avec v2, le champ `production` manque dans le manifeste ou le champ `executionComparison` dans la comparaison des PDF, renvoyez la requête concernée avec v1.

`fontEvidence` / `fontDiff` — Les noms, l’incorporation et les sous-ensembles des polices du PDF sont comparés séparément des versions enregistrées fixées pour chaque tâche. Aucune nouvelle inspection ne démarre. Les données absentes ou partielles sont ignorées.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Consultez les entrées, les conditions et les mesures par étape. Utilisez `limit` puis passez `page.nextOffset` à `offset` pour la page suivante. (`Prefer: render-production-v5`) Avec `render:pdf:inspect`, vous pouvez aussi lire les messages qpdf enregistrés. Le PDF peut s’ouvrir même si le contrôle de la structure échoue.
  - **Vérification de la structure du PDF**
    - `passed` — Réussie
    - `failed` — Échec
    - `requires_review` — À vérifier
    - `not_checked` — Impossible de vérifier la structure du PDF. Avant la version 8, une erreur de lecture pouvait être signalée comme un échec du contrôle. Demandez un nouveau rapport.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Le rapport affiche jusqu’à six lignes de qpdf et signale toute coupure. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Demandez d’abord une inspection par PDF et attendez les deux rapports. Comparez les deux rapports avec les identifiants des tâches et les SHA-256 des PDF. Vérifiez séparément les métadonnées, le texte et les images des pages. Une empreinte seule ne garantit pas la reproductibilité. Le PDF et le SVG peuvent différer.

### Révisions et stockage {#api-revisions}

| Méthode | Chemin | Usage |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Enregistrer des sources prêtes comme révision immuable |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Obtenir l’historique des tâches d’une révision |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Lister les fichiers d’une révision enregistrée ou lire du texte avec `path` |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Comparer un fichier entre deux révisions enregistrées du même projet. Poursuivre avec `nextOffset` |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Reconvertir une révision |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Lire les conditions, l’adoption et, sur demande, l’historique des modifications de révisions |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Remplacer les conditions à la version attendue |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Définir ou retirer la révision adoptée |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Voir la conservation des résultats du projet](/fr/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Supprimer les résultats non protégés (`plan.cleanup`). Vérifiez et expliquez les effets. Renvoyez avec `planHash` après confirmation. La levée de la protection peut entraîner une expiration immédiate. `release-all` retire toutes les protections supplémentaires. La version finale reste protégée. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Version finale d’un projet](/fr/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Version finale d’un projet](/fr/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Lister ou consigner les relectures de PDF du projet |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Lire le stockage du projet, les références Source visibles par le propriétaire et le quota du compte |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Définir ou retirer la protection explicite d’une révision enregistrée |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Planifier le nettoyage des révisions enregistrées sélectionnées |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Exécuter le nettoyage avec le hachage du plan actuel. La même sélection et le même hachage renvoient le résultat d’origine pendant 24 heures. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Passer `planHash` en paramètre de requête pour savoir, dans les 24 heures suivant le nettoyage, quelles révisions ont été supprimées. Un résultat absent ou expiré renvoie `{"cleanup":null}`. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Télécharger le ZIP Source exact enregistré |

> [!DETAILS] Projets enregistrés et modes de maintenance
>
> - **Aperçu du brouillon partagé.** Avec une clé API disposant de `render:create` et `render:draft:write`, envoyez `version`. En obtenant le jeton du `jobId` renvoyé, le même utilisateur peut lire l’état et les sorties de l’aperçu. Les jetons des aperçus partagés ne permettent ni l’annulation ni la suppression.
> - Utilisez `cursor` et `pageSize` pour les listes. Pour enregistrer une révision, envoyez `sourceId`, `entrypoint`, `displayName` et `originalFilename` à `POST .../revisions`. Cette opération réutilise une révision du même projet sans profil de rédaction si `sourceId`, `entrypoint`, `engine`, `outputs` et `fontIds` correspondent. Le rendu d’une révision (`POST .../render`) exige une `Idempotency-Key` de 16 à 200 caractères. Si vous omettez `outputs`, les réglages initiaux sont utilisés.
> - **Restrictions de maintenance**
>   - `reject-new-jobs` permet de consulter, renommer et supprimer des projets, d’enregistrer des révisions et de préparer des sources. Les nouvelles tâches sont refusées.
>   - `read-only` — La lecture reste possible. Les modifications de projets et l’écriture des sources sont bloquées, y compris les envois déjà réservés.
>   - `lockdown` (`503 LOCKDOWN`) — Les nouvelles demandes, les consultations et les téléchargements sont bloqués. Les transferts s’arrêtent. Les rendus en cours retournent dans la file jusqu’à ce qu’un administrateur relance le service. Même un bref arrêt remet les aperçus, les vérifications de PDF et les tests de documents en file d’attente.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Pour paginer la liste des fichiers du brouillon, indiquez `pageSize` (1 à 50). Passez `nextCursor` dans `cursor` jusqu’à ce que `nextCursor` vaille `null`. En cas de `DRAFT_VERSION_CONFLICT`, ignorez les pages précédentes et recommencez sans `cursor`.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Filtrez les tâches du compte par état, y compris les rendus ponctuels. Les aperçus de brouillons sont exclus. Page suivante — `status=failed&cursor=<nextCursor>`.

Après le nettoyage automatique, les tâches restent dans l’historique jusqu’à l’expiration de leur fiche. Si `status` et `detailAccess` valent `expired`, les détails sont indisponibles.

**`POST /api/v1/projects`** L’en-tête `Idempotency-Key` est facultatif. Renvoyez le même nom et la même clé dans les 24 heures pour récupérer l’ID du projet. Si vous modifiez `displayName`, le serveur renvoie `409 IDEMPOTENCY_CONFLICT`. Si le projet a été supprimé, il renvoie `410 IDEMPOTENT_RESOURCE_GONE`.

## Télécharger une source de rendu ponctuel {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Recherchez par partie du chemin, nom ou ID du projet ou date de création (UTC). Vous pouvez combiner ces filtres. Gardez les filtres et utilisez `nextCursor` même si la page est vide. `nextCursor` → `cursor`.

Au lieu de `date`, indiquez deux dates et heures UTC, de `createdFrom` inclus à `createdBefore` exclu.

`skippedFileNameCount` — Chaque page indique combien de sources la recherche par nom a ignorées faute de liste de fichiers.

`retentionReason=project` — Conservé tant qu’un projet l’utilise. `retentionReason=job` — Conservé tant qu’une tâche l’utilise.

`retention.state=none`, `retention.reasons=["revision"]` — Conservé tant qu’un projet l’utilise. `retention.reasons=["job"]` — Conservé tant qu’une tâche l’utilise.

Utilisez une clé API de rendu avec la portée `render:read:own` et l’identifiant obtenu lors de la réservation de la source, dans l’état de la tâche ou dans le résultat de `create_source` (`source.id`) sur une connexion directe à Remote MCP. Une source prête qui vous appartient et qui est éligible à ce téléchargement reste accessible tant qu’elle est conservée, même sans tâche ou après l’échec d’une tâche. Cette possibilité est enregistrée à la création. Récupérez les sources créées par la modification ou l’enregistrement d’un projet via les API de projet.

`create_source` réutilise en priorité une source identique téléchargeable. Si la seule correspondance est une ancienne source d’origine inconnue, l’outil en enregistre une copie téléchargeable si le quota de stockage le permet. Sinon, il retourne l’ancienne source avec le champ facultatif `source.downloadUnavailableReason` à `"legacy_origin"`. L’identifiant reste utilisable pour le rendu, mais les deux routes de téléchargement renvoient `404 SOURCE_NOT_FOUND`.

Pour un fichier, encodez le chemin relatif complet dans le ZIP comme valeur du paramètre d’URL `path`, en respectant l’orthographe et la casse. Les deux routes renvoient une pièce jointe avec un SHA-256 dans `Content-Digest`, un SHA-256 hexadécimal entre guillemets dans `ETag` et `X-Source-Download-Size` en octets. Le ZIP peut être téléversé à nouveau.

`404` indique une source inconnue ou inaccessible, ou un fichier manquant. `409 SOURCE_NOT_READY` indique un téléversement inachevé. `410` distingue `SOURCE_EXPIRED`, `SOURCE_DELETED` et `SOURCE_ARCHIVE_UNAVAILABLE` (archive manquante ou échec du contrôle d’intégrité). `429 SOURCE_DOWNLOAD_LIMIT` signifie que le propriétaire ou le service a atteint la limite de téléchargements simultanés. Réessayez après la fin d’un transfert.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true` renvoie dans un seul ZIP les résultats d’une tâche terminée et sa source d’origine (`source.zip`). Il faut la clé API de rendu propriétaire de la tâche, avec `render:read:own`. Aucun `jobTicket` n’est nécessaire. Sans `includeSource`, le ZIP ne contient que les résultats. Il comprend les résultats encore conservés ; les aperçus et les journaux peuvent expirer avant le PDF. Tous les fichiers sont vérifiés avant le début du transfert et la requête échoue entièrement si l’un d’eux n’est pas disponible. Une tâche en cours renvoie `409 JOB_NOT_FINISHED`, et des résultats indisponibles renvoient `410 ARTIFACT_NOT_AVAILABLE`. Si la connexion est coupée en cours de route, le ZIP est incomplet. Supprimez-le et réessayez.

`manifest.json` indique la tâche, le moteur, les horaires, les conditions de production, les tailles, les empreintes SHA-256 et les raisons des omissions. `source.zip` reste intact.

Pour un projet enregistré, le ZIP contient le `source.zip` de la révision utilisée pour la tâche. Le téléchargement de cette révision nécessite aussi `render:project:read`. Pour un brouillon, `omitted` indique `unsaved_draft` et la marche à suivre. Si cette version est encore la version actuelle, enregistrez-la comme révision et téléchargez-la.

## Créer une tâche {#ジョブ作成}

### Méthode 1. Préparer des sources réutilisables avant de créer la tâche (recommandé) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Réservez les sources.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Nouvel envoi de `POST` pour la même opération avec la même clé `Idempotency-Key` encore valide**

Taille ou SHA-256 différent → `409 IDEMPOTENCY_CONFLICT`. Pour une requête identique, la réponse dépend de l’état de la Source.

- Réservation active avec un nonce utilisable → `200` (`uploadRequired: true`, `uploadTicket`)
- Envoi en cours → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP présent à la taille enregistrée → `200` (`uploadRequired: false`)
- `ready` — ZIP absent ou de taille différente → `409 SOURCE_NOT_READY`. Refaites la réservation avec une nouvelle clé.

2. Envoyez le ZIP uniquement si `uploadRequired: true`. Il doit correspondre exactement à la taille et au SHA-256 réservés. Si `PUT` réussit, le serveur renvoie HTTP `204`.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Créez la tâche avec le `sourceId` prêt. La valeur par défaut de `entrypoint` est `main.tex` et celle de `outputs` est `["pdf"]`. Demander uniquement `["svg"]` est interdit. Si l’espace libre passe sous le minimum configuré, les nouvelles demandes de tâche renvoient `503 STORAGE_PRESSURE`. C’est aussi le cas de la conversion de révisions enregistrées, des nouveaux aperçus de brouillon et des relances limitées au SVG. Les réservations de l’ancien flux à tâche unique vérifient l’espace lors de l’envoi. Si un administrateur a activé la limite automatique, les nouvelles demandes de tâches renvoient `503 RESOURCE_SHORTAGE` pendant un manque prolongé de ressources. Les tâches acceptées et les demandes répétées avec la même `Idempotency-Key` ne sont pas concernées.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

La réponse omet `uploadTicket` et `uploadUrl` puisque le ZIP est déjà disponible.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Méthode 2. Réserver et envoyer directement pour une seule tâche {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

Envoyez le ZIP à la `uploadUrl` renvoyée (`/api/v1/jobs/{jobId}/source`) avec le `uploadTicket` et la méthode `PUT`. La réponse de réussite est HTTP `204`.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Conservation des sources et Idempotency-Key
>
> - **Sources orphelines et références.** L’échéance applicable est la plus tardive entre l’expiration initiale (1 heure par défaut, réglable de 5 minutes à 24 heures avec `source_orphan_retention_minutes`) et l’éventuelle échéance de conservation liée au rendu. À l’admission d’une tâche ponctuelle, la durée de conservation de sa source est enregistrée (7 jours par défaut). Une tâche ponctuelle ultérieure peut prolonger l’échéance d’une source partagée. Les révisions enregistrées, les sources de brouillons et les anciennes tâches sans politique de conservation des sources peuvent permettre de réutiliser la source au-delà de cette échéance. Si l’échéance est passée lorsque la dernière référence de ce type disparaît, la source devient inaccessible et peut être supprimée. Une référence ne remet pas à l’état prêt une source en cours de téléversement ou de suppression.
> - **Signification de `expiresAt`.** Lorsque `uploadRequired` vaut `true`, le ticket indique l’échéance de la réservation de téléversement (10 minutes). Lorsque la source est prête, il indique l’échéance applicable décrite ci-dessus. Les métadonnées de téléchargement de la [page de la source dans l’application web](/fr/docs/web/#source-downloads) utilisent la même échéance. Dans ces métadonnées, `expiresAt` vaut `null` si des références permettent de réutiliser la source ou si celle-ci ne peut pas être téléchargée. Un `sourceRef` MCP est valable au maximum 15 minutes et ne prolonge pas la conservation.
> - L’origine de la source détermine si elle est téléchargeable comme source ponctuelle. Les anciennes sources dont l’origine ponctuelle a pu être établie sont aussi éligibles. Une ancienne source d’origine inconnue peut encore servir au rendu. Utilisez les routes de téléchargement des projets pour les entrées des révisions.
> - **Traitement de `Idempotency-Key`.** Lorsqu’un ZIP identique est réutilisé, la clé est enregistrée pendant 24 heures à compter de l’acceptation. Une retransmission ne prolonge pas ce délai. Pendant cette période, un contenu différent renvoie `409`, des sources initiales expirées renvoient `410`, des sources supprimées renvoient `404` et un envoi en cours renvoie `409`. Après 24 heures, la clé peut être réutilisée sans attendre le nettoyage périodique. Cela ne restaure pas les sources initiales.

### Disponibilité anticipée du PDF et nouvelles tentatives SVG {#pdfの先行公開とsvgの再試行}

Pour le web et la CLI, consultez [Obtenir les PDF, PNG et SVG](/fr/docs/outputs/).

- **Accès anticipé et `stages`.** Pour une tâche PDF et SVG, le PDF vérifié et les aperçus sont accessibles avant la fin des SVG. Le `status` global indique le résultat de l’ensemble. `stages.pdf` (avec `sha256`) et `stages.svg` (avec `attempt`) indiquent l’état, l’heure de fin et les erreurs de chaque phase. Ces champs ne sont pas déduits pour les anciennes tâches.
- **Relancer uniquement les SVG.** Utilisez `POST /api/v1/render-tickets` avec une clé d’API (le `jobTicket` n’est pas accepté), le corps `{"retrySvgJobId":"job_..."}` et une `Idempotency-Key`. La réponse contient le `jobTicket` initial et l’extraction est relancée sans recompiler le PDF ni prolonger sa conservation. Huit tentatives au plus sont admises, première comprise, si les sources, le PDF et l’environnement d’exécution correspondent. Les diagnostics SVG figurent dans `svg/compile.log`, `svg/errors.json` et `svg/dependencies.json`.

> [!DETAILS] Coordonnées et schéma de svg/manifest.json (schemaVersion 2)
>
> Les SVG sont enregistrés comme `svg/objects/math-NNNNNN.svg` ou `tikz-NNNNNN.svg` avec `Content-Type: image/svg+xml` et `Content-Disposition: attachment`. Si le nombre d’objets ne correspond pas ou si du contenu actif est détecté (références externes, scripts ou attributs d’événements), la tâche entière échoue. `svg/manifest.json` associe les objets aux positions. Les nouvelles sorties utilisent toujours `schemaVersion: 2` et la lecture de la version `1` reste compatible. Si rien n’est extrait, `objects` est un tableau vide.
>
> - **Coordonnées (`coordinateSystem`).** `id` et `page` commencent à 1. L’unité est le point PDF (1/72 de pouce), avec l’origine dans le coin supérieur gauche, x vers la droite et y vers le bas.
> - **Position connue (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Position inconnue (`placementStatus: "unknown"`).** Si SyncTeX ne peut pas distinguer plusieurs expressions sur une même ligne, par exemple, `page`, `x` et `y` sont omis sans estimation. Dans ce cas, `width` et `height` mesurent le SVG extrait et non sa position dans le PDF. Vérifiez `schemaVersion` et `placementStatus` avant de superposer l’objet au PDF.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## Envoyer le ZIP {#zipアップロード}

Ce point de terminaison envoie un ZIP à une tâche réservée avec l’ancien parcours. Pour des sources préparées séparément, utilisez `PUT /api/v1/sources/{sourceId}/content`.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## États d’une tâche {#ジョブ状態}

| État | Signification | Action du client |
| --- | --- | --- |
| `reserved` / `uploading` | Réservée ou en cours d’envoi | Envoyer le ZIP avant expiration |
| `queued` / `validating` / `running` | En attente, validation ou compilation | Espacer les consultations |
| `succeeded` | Réussite | Télécharger le PDF et les fichiers nécessaires |
| `failed` / `timeout` / `rejected` | Échec, délai dépassé ou rejet | Examiner les erreurs |
| `canceled` | Annulée | Créer une tâche si nécessaire |
| `deleting` / `deleted` / `expired` | Suppression en cours, supprimée ou expirée | Créer une tâche si nécessaire |

### Conservation et protection des téléchargements en cours {#render-retention}

`retention.deadline`, `retention.reasons` — Échéance et motifs de conservation de la source ou du résultat. Le lien expire séparément. `none` = Sans échéance, `unknown` = Inconnu.

Après le nettoyage automatique des résultats ponctuels, vous pouvez relancer la tâche tant que le Source et l’historique restent disponibles.

Pour les nouvelles tâches, les résultats expirent par défaut après 7 jours pour un rendu ponctuel et 30 jours pour un rendu de révision de projet. Le délai commence à la publication du PDF, à défaut à la fin ou à la dernière mise à jour de la tâche. Après expiration, aucun nouveau téléchargement ne peut commencer, même s’il reste des fichiers à nettoyer. Cette règle s’applique au web, à l’API, au moteur de rendu et à Remote MCP. Les téléchargements, récupérations de ZIP et lectures MCP commencés dans les délais renouvellent leur protection contre la suppression uniquement pendant le transfert des données. Elle est libérée à la fin ou à la déconnexion. Après une interruption anormale, elle expire 5 minutes après son dernier renouvellement. Si le renouvellement échoue, le transfert est interrompu sans réactiver de fichiers expirés.

Chaque nouvelle tâche enregistre ses paramètres de conservation à l’admission. Les modifications concernent les nouvelles tâches. La [version finale d’un projet](/fr/docs/projects/#project-final-version) conserve sans échéance le PDF sélectionné et les sorties SVG publiées. Voir les [réglages de conservation dans l’administration](/fr/docs/server-setup/#render-retention-controls). Les protections distinctes persistent si vous changez de version finale. Levez les deux protections avant de supprimer une tâche ou un projet ou de relancer le SVG.

## Erreurs courantes {#共通エラー}

Lorsque vous signalez une erreur, indiquez la valeur de l’en-tête de réponse `X-Request-Id`. Dans les erreurs JSON standard, `error.requestId` contient la même valeur. Pour MCP et OAuth, consultez l’en-tête.

Les API HTTP renvoient cet en-tête en cas de succès comme en cas d’erreur. Elles acceptent un identifiant de 1 à 128 caractères ASCII (lettres, chiffres, `_`, `-`, `=`). Si l’identifiant est absent, invalide ou conforme à un format connu de données d’authentification, elles génèrent un UUID. Cet en-tête est consigné dans les journaux. N’y placez jamais de données d’authentification ni de contenu de document. La passerelle MCP publique attribue toujours un nouvel UUID et le transmet à Renderer lors des appels HTTPS authentifiés.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| État HTTP | Signification | Quand réessayer |
| --- | --- | --- |
| `400` | Entrée, en-têtes ou contenu ZIP incorrects | Corriger les données avant l’envoi |
| `401` / `403` | Jeton non valide, expiré ou de portée insuffisante | Vérifier les identifiants et permissions |
| `404` / `410` | Tâche ou fichier absent, tâche appartenant à une autre clé ou sources expirées | Créer une tâche si nécessaire |
| `408` | `UPLOAD_TIMEOUT` | Réessayez l’envoi |
| `409` | État incompatible ou conflit de `Idempotency-Key` | Consulter l’état actuel |
| `429` / `503` | Limite de fréquence, manque de capacité, file pleine ou maintenance | Attendre avant de réessayer |

## Exemple avec curl {#curlの例}

Cet exemple complet pour Bash sous Linux réserve les sources, envoie `source.zip`, interroge l’état toutes les 2 secondes jusqu’à 60 fois puis enregistre le PDF. Exécutez-le dans le dossier du ZIP. Il nécessite `curl`, `jq`, `sha256sum` et `uuidgen`. Pour un service auto-hébergé, modifiez `base`.

> [!DETAILS] Envoyer un ZIP et télécharger le PDF
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

Si la tâche est encore en attente après 60 consultations, utilisez le `jobId` affiché pour consulter la même tâche plus tard. Si `jobTicket` expire, appelez `POST /api/v1/job-tickets/{jobId}` avec la clé d’API ayant créé la tâche. Les exemples suivants couvrent la réservation et l’envoi du ZIP.

## PowerShell {#powershell}

> [!DETAILS] Exemple PowerShell
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] Exemple JavaScript / TypeScript
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Exemple Python
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Polices supplémentaires {#追加フォント}

Les polices envoyées sont privées. Seuls les administrateurs peuvent partager les leurs. Les autres utilisateurs peuvent lire l’original via TeX. Ne partagez que si la redistribution est autorisée.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

Envoyez un fichier TTF, OTF, TTC ou OTC de 32 MiB maximum à `POST /api/v1/fonts` au format `application/octet-stream`. La limite pour `licenseText` est de 64 KiB. Le serveur conserve le nom d’origine `.otc` et enregistre le fichier sous le nom `.ttc`. Un conflit de noms interrompt toute l’importation. Pour tous les formats, le serveur compare les noms de fichiers enregistrés sans distinguer les majuscules des minuscules.

Utilisez un nom de fichier ASCII de 128 octets maximum, extension comprise.
Envoyez une ligne JSON en UTF-8, LF et les octets de la police. Indiquez la taille totale dans Content-Length.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Utilisez `fontIds` pour le rendu d’une Source ou l’enregistrement d’une révision. Les modifications et l’aperçu du brouillon reprennent la sélection. MCP ne permet pas d’envoyer de polices. Les polices supplémentaires exigent LuaLaTeX ou XeLaTeX. Sélectionnez au plus 16 polices (64 MiB). `"fontIds": ["font_…"]`

Lors d’une nouvelle tentative d’enregistrement du brouillon, l’ordre de `fontIds` est libre. Omettez le champ pour conserver les polices de la version de base ou envoyez `[]` pour effacer la sélection.

Une famille peut avoir des fichiers Regular et Bold séparés. Utilisez des noms de fichiers et de styles distincts. La graisse, l’inclinaison ou la largeur doit différer. Sélectionnez une police variable seule dans sa famille.

Pour vérifier les polices, envoyez `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` ou `{"projectId":"project_…","revisionId":"revision_…"}` à `POST /api/v1/fonts/check`. La réponse contient `items`, `candidates`, `unavailable`, `truncated`.

Ajoutez `"diagnosis":{"characters":"A字"}` pour obtenir le diagnostic local dans `diagnosis.items` dans le même ordre. L’échantillon accepte jusqu’à 32 unités de code UTF-16. `not_checked` signifie que la vérification reste à faire. Aucune police n’est téléchargée ni sélectionnée.

Ajoutez `Prefer: diagnostics-fonts` à `GET /api/v1/job-tickets/{jobId}/diagnostics` pour obtenir `diagnostics.missingFonts`.

Les administrateurs peuvent envoyer `{"fontIds":["font_…"]}` à `/fonts/export` puis transmettre le fichier `application/octet-stream` reçu à `/fonts/import` (≤ 16 polices, 32 MiB). Pour supprimer les envois expirés, envoyez `{}` à `/fonts/diagnose` et utilisez le `plan` reçu dans `{"repair":"…"}`.

L’enregistrement vérifie aussi la compatibilité des polices héritées avec le moteur choisi. Chaque processus peut exporter deux paquets à la fois. `503 FONT_EXPORT_BUSY` indique qu’il faut attendre le nombre de secondes précisé dans `Retry-After` avant de réessayer.

Vérifiez que la licence autorise l’utilisation sur le serveur, l’incorporation et le partage. Envoyez un fichier à la fois, sans archive.

Utilisez LuaLaTeX pour les polices variables. Les polices couleur ne sont pas prises en charge. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

Dans `faces[]`, `version` indique la version du fichier ou une chaîne vide si elle est inconnue. `licenseName` et `licenseText` ne figurent dans la réponse que si ces données sont lisibles. Vous pouvez enregistrer une police même si `fsType` est différent de zéro. Si l’incorporation est refusée lors de la conversion, le diagnostic peut indiquer `font-embedding-restricted`.
