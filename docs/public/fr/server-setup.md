---
slug: server-setup
category: Auto-hébergement
title: Assistant de configuration du serveur
description: Configurez l’authentification, HTTPS et les limites d’exécution sur un serveur préparé depuis un navigateur ou un terminal.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "b1d6cbe67f02"
translatedFrom: "8d2377fb6e50"
---

## Choisir une procédure {#どの手順を使うか}

Pour une nouvelle installation, [préparez le serveur](/fr/docs/self-hosting/#準備するもの) et ouvrez l’assistant dans un **navigateur**. Sur une installation existante, le même assistant permet de modifier la connexion et les limites d’exécution.

- Exécutez `sudo /usr/bin/n624-latex server setup --plan` sur le serveur pour vérifier les paquets nécessaires et l’espace disponible. Corrigez les points signalés puis relancez la vérification.
- La première configuration comporte cinq étapes. Ensuite, consultez l’état dans la vue d’ensemble et appliquez un groupe de paramètres à la fois. Utilisez `--ingress` pour ouvrir directement Réseau et HTTPS. Les contrôles automatiques ne prolongent pas la session. Elle se ferme après 10 minutes d’inactivité ou 30 minutes au total.
- Si Docker signale des modules du noyau manquants sur un hôte minimal, suivez les instructions puis réessayez. Par exemple, si `nf_tables` est requis, un administrateur doit exécuter `sudo modprobe nf_tables`.

## Ouvrir dans le navigateur {#ブラウザで開く}

Connectez-vous en SSH avec le compte de déploiement non root et exécutez la commande suivante. **Gardez le terminal ouvert jusqu’à la fin de la configuration.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. À la première installation, examinez les tâches de préparation et saisissez `PREPARE` pour poursuivre. Attendez le téléchargement de la version signée, la préparation des services et la création et vérification du premier environnement TeX.
2. Repérez l’URL à usage unique dans le terminal. Elle est valable **5 minutes**.
3. Ouvrez-la sur le serveur ou configurez une **redirection de port SSH** pour accéder au même port depuis votre machine. Si le port affiché est `41234`, exécutez la commande suivante dans un autre terminal local et ouvrez dans le navigateur l’URL indiquée par l’assistant.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Gardez l’URL de configuration confidentielle et n’exposez son port ni sur Internet ni via un proxy inverse.

## Vérifier et appliquer la configuration {#プレビューから適用まで}

1. **Choisissez le mode d’accès et la méthode de connexion.** Pour une nouvelle installation, configurez HTTPS et le premier propriétaire. Saisissez les mots de passe et secrets de client OIDC dans les champs masqués prévus à cet effet.
2. **Examinez l’aperçu.** Vérifiez l’URL publique et la méthode de connexion. Si vous changez de méthode, préparez l’identité du propriétaire pour la nouvelle méthode pendant que votre accès actuel fonctionne encore.
3. **Appliquez les modifications.** Attendez le démarrage ou le redémarrage des services.
4. **Connectez-vous et créez un PDF.** Utilisez une autre fenêtre du navigateur pour [vérifier l’installation](/fr/docs/self-hosting/#導入完了の確認).

Si vous activez les mots de passe et OIDC lors d’une nouvelle installation, inscrivez d’abord le propriétaire par mot de passe et ajoutez les valeurs OIDC `issuer` et `subject` à ce compte. Dans les limites d’exécution, le seuil de démarrage correspond à la mémoire libre requise avant de lancer une tâche, et la limite d’exécution à la mémoire utilisable par le conteneur.

Activé par défaut pour Access, désactivé pour OIDC. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Seule l’identité vérifiée est liée après approbation. La demande exige la même origine et ne crée aucune session.

Si l’assistant signale un échec d’écriture dans le journal d’audit, vérifiez le résultat de l’opération. Cet échec n’annule pas une modification déjà appliquée.

Sur un serveur autonome déjà installé, ouvrez **Mettre à jour la configuration HTTPS gérée par l’assistant** dans la vue d’ensemble du navigateur ou le menu du terminal. Vous pouvez désactiver ou réactiver les mises à jour de la configuration Nginx dédiée si sa gestion est vérifiée. Un ancien fichier sans enregistrement doit correspondre exactement au modèle et recevoir une seule confirmation de l’administrateur. Si vous le gérez vous-même, ne confirmez pas. Ce choix vaut pour les futures mises à jour. La configuration active de Nginx reste inchangée.

[Admin Web](/admin/system/) — **Gestion de la configuration HTTPS**

`n624-latex admin system status --json` affiche l’état de la gestion HTTPS. Si le service de mise à jour ne peut pas vérifier l’état actuel, le résultat est `unavailable`. `managed` ne suffit pas à autoriser les mises à jour automatiques. Continuez à gérer votre propre proxy séparément.

- Vérifier la politique sur le serveur — `sudo n624-latex server config ingress-policy status --format text`
- Vérifier après interruption de la configuration — `sudo n624-latex server config status`
- Uniquement si la configuration doit être récupérée — `sudo n624-latex server config recover`

Si un rechargement est en attente ou si les enregistrements divergent, arrêtez et conservez-les pour examen local.

## Examiner une modification interrompue {#中断した変更を確認する}

- Si la connexion est coupée après le début de l’application des changements, vérifiez d’abord le résultat de la même opération.
- Si le processus de l’assistant s’est arrêté, relancez-le pour la même cible et choisissez **Recover** sur le web ou **`RECOVER`** dans le terminal. Si un propriétaire est déjà inscrit, l’assistant réutilise son inscription et poursuit jusqu’à la confirmation. Cette récupération de la configuration ne restaure pas une ancienne sauvegarde de la base.
- Les fichiers de récupération peuvent contenir des secrets TLS ou OIDC. Évitez de les modifier manuellement. Si vous demandez de l’aide, fournissez uniquement l’étape et le code d’erreur affiché.

## Ouvrir dans un terminal {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Ouvrez une catégorie et sélectionnez les réglages à modifier. Appuyez sur Entrée pour conserver une valeur. Revenez au menu pour vérifier les changements. Configurez le HTTPS automatique sur le réseau local dans la catégorie réseau et HTTPS.

La configuration initiale affiche les prérequis et l’espace libre. Vous pouvez enregistrer l’agent ou passer cette étape. Sur un serveur installé, vérifiez l’état et la récupération après mise à jour, gérez l’agent ou choisissez la récupération locale. Vérifiez la cible avant de saisir `APPLY`. La révocation de toutes les clés externes désactive aussi les clés de rendu. Dans `n624-latex admin`, choisissez `tex` → `history` pour consulter les motifs et résultats.

Dans le terminal, omettez `--approval` pour `config apply`, les changements du relais HTTPS et la rotation ou la suppression de clés de ticket. Vérifiez le plan et tapez `y` pour l’appliquer. Pour `restore apply`, tapez le nom exact de la sauvegarde.

Si la restauration est interrompue, choisissez `RECOVER` dans le menu de restauration et saisissez `RECOVER` pour confirmer, même si la liste ne se charge pas.

### Configuration non interactive {#non-interactive-server-settings}

Utilisez ces commandes pour une première installation avec HTTPS dédié ou Cloudflare, et pour modifier l’authentification, la publication, les limites ou l’inactivité. Consultez le schéma et examinez les changements et leurs effets. Placez l’identifiant renvoyé dans `approval` et répétez la même modification.

Pour la [configuration initiale](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`), omettez `--reason`. Cet exemple modifie la limite de la file d’attente sur un serveur existant.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

La sortie par défaut est en JSON. Utilisez `--format text` pour les tableaux. Les codes de sortie sont 0 pour le succès, 2 pour une saisie ou une approbation invalide, 3 pour l’authentification ou les droits, 4 pour un échec et 5 si une récupération est nécessaire. Après une interruption, consultez `server config status` et utilisez `server config recover` si nécessaire. Préparez le propriétaire avec `server auth prepare-owner` avant de changer de méthode. Transmettez les secrets via l’entrée standard ou des fichiers privés. [Première installation, entrées privées et contrat JSON](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Rétablissement interactif de la connexion {#interactive-auth-recovery}

Consultez l’état OIDC avec `server auth oidc status`. Dans un terminal, utilisez `server auth oidc confirm --owner-id ID` pour valider une nouvelle connexion du propriétaire ou `server auth oidc discard` pour supprimer la copie locale précédente. En cas de fuite, révoquez immédiatement le secret chez le fournisseur. Supprimez la copie locale conservée.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Utilisez un terminal root privé sans enregistrement. Pour OIDC, désactivez d’abord la journalisation des corps, paramètres de requête, en-têtes et réponses sur les serveurs en périphérie. Saisissez `POLICY` pour rétablir la politique de connexion précédente ou `RETAINED` pour rétablir le secret OIDC précédent confirmé. La saisie est masquée. `Ctrl+C` annule avant validation.

**OIDC**  Dans une fenêtre privée, ouvrez `/login/recovery/` sur le site public de confiance. Vérifiez l’hôte et le port HTTPS avant de saisir le code à usage unique. Vérifiez l’adresse du fournisseur avant de vous connecter.

### Modifier la limite de la file sur un serveur en service {#稼働中のキュー上限を変更する}

`system config` affiche pour chaque réglage la valeur effective, la source, la valeur par défaut de l’hôte, l’unité et la plage autorisée. Par exemple, pour limiter à 50 toutes les tâches inachevées, en attente ou en cours, exécutez ces commandes.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Cette commande supprime le remplacement et rétablit la valeur par défaut de l’hôte.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Paramètres](/admin/settings/) → **Longueur maximale de la file** → **Modifier**. Pour supprimer un remplacement, choisissez **Rétablir la valeur par défaut de l’hôte**, indiquez un motif et confirmez. Définir ou supprimer un remplacement nécessite l’accès en écriture à l’Admin API. Seul un propriétaire peut augmenter une limite.

Dans Administration → Utilisateurs, ouvrez **Utilisation et limites** pour voir le stockage utilisé, les tâches en attente ou en cours, les limites et leur origine. Seuls les propriétaires peuvent augmenter les limites, même par réinitialisation. Une baisse préserve les fichiers et les tâches acceptées. Chaque utilisateur peut consulter ses limites dans Stockage ou avec `n624-latex projects storage <project-id>`.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### Conditions de démarrage d’un rendu {#start-conditions}

Avant de démarrer, le Worker vérifie la RAM libre, la pression mémoire, la pression des E/S disque et l’espace de stockage libre. Tant qu’une condition n’est pas remplie, les nouvelles tâches restent en file d’attente. Elles démarrent automatiquement dès que toutes les conditions sont remplies. Les tâches en cours se poursuivent. Ces vérifications ne réservent pas de mémoire et ne changent pas la limite de mémoire d’un rendu en cours.

La pression (PSI de Linux) est la part des 10 dernières secondes pendant laquelle toutes les tâches actives étaient bloquées en attente de mémoire ou d’E/S disque. Les limites par défaut sont de 10 % pour la mémoire et de 50 % pour les E/S disque. Indiquez un pourcentage supérieur à 0 et d’au plus 100, ou `off` pour ignorer cette vérification. Celle de la RAM libre reste active.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

La clé de la pression mémoire est `renderer_memory_psi_limit_percent`. Avec une limite élevée ou `off`, une tâche peut démarrer alors que l’hôte manque de mémoire ou que son stockage est surchargé. Le rendu peut alors ralentir d’autres services ou manquer de mémoire. Seul un Owner peut relever une limite ou désactiver une vérification. Sur les hôtes sans PSI, ces vérifications sont ignorées.

Les sauvegardes planifiées, les mises à jour planifiées de TeX, le nettoyage automatique des images et les nettoyages supplémentaires des fichiers expirés vérifient aussi cette charge avant de démarrer. Une sauvegarde et un travail sur les images évitent également de démarrer en même temps. Une sauvegarde planifiée attend jusqu’à 30 minutes. Les mises à jour de TeX et le nettoyage des images attendent jusqu’à 24 heures. Ils démarrent ensuite même sous charge, mais une mise à jour de TeX signale une erreur si l’espace libre reste insuffisant. Les nettoyages supplémentaires sont laissés au nettoyage horaire, qui s’exécute toujours. Les mises à jour de sécurité, la récupération, les mises à jour de l’application et les tâches lancées manuellement n’attendent pas. La [page Système](/admin/system/) affiche les tâches en attente et les raisons.

### États de fonctionnement et métriques {#operating-states}

Le panneau **États de fonctionnement** de la page Système de l’administration et `health` dans `n624-latex admin system status --json` présentent séparément les services, le Worker, Docker, l’acceptation des nouveaux travaux et le démarrage des rendus.

- La veille est un arrêt normal. La prochaine requête ou le prochain travail démarre le service.
- Tant que les ressources de l’hôte sont insuffisantes, les rendus attendent, puis démarrent d’eux-mêmes lorsqu’elles redeviennent suffisantes. Ce n’est pas une panne et aucun service ne doit être redémarré.
- **Non vérifié** signifie qu’aucune information actuelle n’est disponible. Docker n’est vérifié que lorsque le Worker l’utilise.

Le serveur peut aussi fournir des métriques Prometheus à un système de supervision. Elles sont désactivées par défaut. Une fois activées, seuls les administrateurs de cet hôte peuvent les lire, par un socket local. Elles ne sont disponibles ni sur le site ni par l’API. Le serveur ne conserve aucun historique et n’envoie rien à l’extérieur. L’application du réglage redémarre le Worker.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Consultez [États de fonctionnement et métriques (en anglais)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) pour le sens de chaque valeur, un exemple avec le node exporter de Prometheus et les limites.

### Construire avec Image Manager {#runtime-builder}

Désactivé par défaut. Préparez le constructeur avant de l’activer. Le Runtime actif reste en service. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Conserver les anciennes images de rendu pour les aperçus {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Désactivez cette option pour gagner de la place. Si l’image d’origine manque, les nouveaux aperçus utilisent l’image actuelle et peuvent avoir un aspect différent. Les PDF enregistrés et les aperçus existants restent inchangés.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Limiter les nouvelles tâches pendant un manque prolongé de ressources {#shortage-limit}

Par défaut, le serveur continue d’accepter les tâches quand les ressources manquent et les laisse en attente. Il peut aussi cesser d’accepter de nouvelles tâches lorsqu’aucune n’a pu démarrer pendant un nombre donné de minutes consécutives. Indiquez de 5 à 1440 minutes. La valeur par défaut `0` désactive cette limite.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Tant que la limite est active, les nouvelles tâches, les nouveaux aperçus de brouillon et les nouvelles tentatives renvoient `503 RESOURCE_SHORTAGE`. Les tâches acceptées restent en attente, et vous pouvez toujours consulter et annuler des tâches et télécharger des résultats. La limite prend fin quand une mesure montre qu’un travail peut démarrer, quand les ressources sont illisibles ou après deux minutes sans mesure. Elle ne redevient active qu’une fois la durée entière de nouveau écoulée. Les modes de maintenance sont indépendants et la limite ne les modifie jamais.

La [page Système](/admin/system/) indique si la limite est active. Seul un propriétaire peut choisir une durée plus longue ou désactiver la limite. Les 30 minutes ci-dessus sont un exemple, et non une recommandation issue de mesures. Observez la **Durée d’attente** sur cette page et choisissez une durée supérieure aux manques de ressources habituels de votre hôte.

### Conservation des rendus et des sources {#render-retention-controls}

**Appliquer la conservation aux données existantes** — `POST /system/retention`, `admin:jobs:write`

- **Données à modifier** — Résultats (`outputs`) / Fichiers d’entrée (`sources`)
- **Champ d’application** — Un utilisateur (`--user <user-id>`) / Tous les utilisateurs

Dans l’administration, vous pouvez passer une page sans la modifier. Seuls les délais comptés sur cette page sont raccourcis. Si les données changent, vérifiez à nouveau la même page et confirmez le nouveau plan.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Réglez la durée et la conservation longue durée dans les limites du compte. Seul le propriétaire peut prolonger la conservation de l’historique, même par réinitialisation.

- Prochain nettoyage — Conservation de l’historique des entrées (`source_history_retention_days`), Conservation du journal d’audit (`audit_log_retention_days`).
- Nouveaux projets (`project_output_mode`) — Durée limitée `timed`, Version finale uniquement `final`, Conversions choisies `individual`, Dernière conversion réussie `latest`, Toutes les conversions réussies `all`
- Autoriser la conservation des résultats de conversion sans limite de durée (`allow_project_artifact_pinning`) — Oui `allow`, Non `deny`

Si le serveur ou le compte interdit la conservation illimitée, les résultats des nouveaux projets expirent quel que soit le réglage par défaut.

Avec `--user`, fixez une limite par utilisateur dans la limite du serveur. Régler `allow_project_artifact_pinning` sur `deny` bloque les nouvelles conservations de longue durée. Les précédentes restent en place. Seul un propriétaire peut lever cette restriction.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Dans [Paramètres, dans l’administration](/admin/settings/), vérifiez les réglages en vigueur et prévisualisez les modifications. Vous pouvez aussi utiliser `n624-latex admin system config preview <key> [value]`. Réglez séparément la conservation des résultats ponctuels, des résultats de projet et des sources ponctuelles. Chaque nouvelle tâche enregistre ces valeurs à son admission. Les paramètres de conservation sont aussi enregistrés à l’admission des aperçus de brouillon. S’applique aux tâches nouvellement acceptées. Le nettoyage utilise la valeur par défaut de l’hôte pour les anciennes entrées sans valeur enregistrée. Voir la [conservation des rendus et la protection des téléchargements](/fr/docs/api/#render-retention).

### Anciennes versions et installations manuelles {#旧版-手動配置の場合}

> [!DETAILS] Exécuter directement server-setup.mjs
>
> Si vous avez préparé votre serveur sans APT avec un utilisateur dédié, Node.js et Docker sans privilèges root, et placé une version vérifiée dans `/opt/latex-renderer/current`, appelez `server-setup.mjs` directement. Pour préparer un nouvel hôte, consultez les [instructions manuelles](/fr/docs/self-hosting/#現在の提供状況).
>
> | Tâche                                                 | Argument de lancement | Conditions                                                                                              |
> | ----------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------- |
> | Modifier l’authentification ou les limites existantes | `--existing`          | Propriétaire inscrit et services opérationnels                                                          |
> | Configurer et inscrire le premier propriétaire        | `--initial`           | Distribution et environnement préparés, sans configuration opérationnelle ni base de données antérieure |
> | Modifier le HTTPS dédié géré                          | `--ingress`           | HTTPS standalone dédié. La migration depuis un Nginx partagé est une opération distincte.               |
>
> - **Interface en terminal**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Interface du navigateur**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

Consultez la [spécification des entrées et de la récupération de l’assistant](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md).

## Clés de signature des tickets {#ticket-keys}

Renouvelez la clé dans la configuration du serveur. `server setup --web` / `server setup --cui`. Prévoyez quelques minutes pour le redémarrage des API. Les rendus en cours continuent. En temps normal, supprimez l’ancienne clé après 35 minutes. En cas de fuite, le propriétaire doit la révoquer immédiatement dans Administration → Système. Ses tickets en cours deviennent invalides.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Récupération en attente — `sudo n624-latex server config recover`

## Polices et conditions requises {#font-status}

Sur un serveur déjà installé, l’option **Polices et conditions requises** du menu du terminal indique comment consulter les mises à jour.

**Connectez-vous en tant qu’administrateur → [Polices](/admin/fonts/) → Téléchargement de polices externes**

Les téléchargements et l’accès des utilisateurs ordinaires sont désactivés par défaut, même sur les serveurs existants. Seul Google Fonts est présélectionné. L’enregistrement ne lance aucun téléchargement ni aucune mise à jour automatique. Vous pouvez ajouter des fichiers même si les téléchargements sont désactivés.

Choisissez les sources, autorisez les téléchargements et enregistrez. L’accès des utilisateurs ordinaires se règle séparément.

Un administrateur autorise les téléchargements depuis la source. Le propriétaire active la cible et les mises à jour normales hebdomadaires. Les contrôles de sécurité sont automatiques. Les versions épinglées et les pauses après restauration sont conservées.

Les anciennes versions restent protégées tant que 30 jours consécutifs ne se sont pas écoulés sans référence. Le serveur vérifie que la création, le contrôle et la publication de l’archive sont terminés et que la sauvegarde a fini de lire les polices. La même archive doit avoir été vérifiée avec succès dans la génération actuelle.

La suppression n’attend pas la fin du transfert. Les échecs de transfert sont toujours signalés.

Pour consulter vos propres cibles de mise à jour et leur historique, exécutez cette commande avec votre clé d’administration. Elle doit permettre la lecture des informations système `admin:system:read`. La valeur fixe du retrait des anciennes versions ne renseigne pas sur son fonctionnement réel.

`n624-latex admin system font-updates --format text`

## Envoi des notifications {#notification-delivery}

L’envoi est désactivé par défaut. Après l’installation, le propriétaire du serveur peut choisir les événements par destination dans le navigateur ou le terminal, enregistrer et envoyer un test. Utilisez HTTPS avec une clé HMAC d’au moins 32 caractères ou SMTP. Pour SMTP, choisissez TLS dès la connexion (port 465 en général) ou STARTTLS (port 587 en général).

Sélectionnez chaque événement de police séparément. Les messages omettent les noms des polices personnelles, fichiers, documents et projets.

Sélectionnez les événements. Laissez tous les champs de destination vides pour la conserver. La modifier ou la désactiver efface les messages en attente. Si vous conservez la destination, seuls les messages en attente pour les événements désélectionnés sont supprimés.

Le test utilise la destination enregistrée. Appliquez d’abord les modifications de ce canal. Vérifiez l’identifiant avant de confirmer. Il change quand vous remplacez la destination et ne révèle aucune adresse.

La mise en file d’attente indique que le serveur a accepté le test. Vérifiez sa réception à destination. En cas de doute sur son acceptation, consultez l’état de livraison dans les notifications d’Admin Web avant de réessayer.

Si la destination enregistrée ou les événements de ce canal changent pendant la vérification, l’assistant annule l’enregistrement, la désactivation ou le test. Rouvrez les paramètres d’envoi des notifications et vérifiez les valeurs actuelles.

Le serveur signale l’ouverture et la résolution des incidents et fait jusqu’à cinq tentatives. Les propriétaires peuvent vérifier les échecs et la file d’attente, corriger les paramètres et envoyer un test.

**Webhook (JSON)**

| Champ | Signification |
| --- | --- |
| `id` | Identifiant de l’événement |
| `kind` | Type de notification |
| `state` | État |
| `severity` | Gravité |
| `time` | Date et heure |
| `text` | Message |
| `link` | Lien vers les notifications |
| `backupFailure` | [Motif de l’échec (facultatif)](/fr/docs/backups/). Exemple — `data_growth` (Le volume de données a augmenté pendant la sauvegarde) |
| `nextBackupAt` | Prochaine sauvegarde automatique (UTC, facultatif) |

Seul un événement `backup_failed` à l’état `opened` peut inclure les deux derniers champs.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
