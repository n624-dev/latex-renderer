---
slug: backups
category: Auto-hébergement
title: Créer, vérifier et restaurer des sauvegardes
description: Distinguez sauvegardes périodiques et points de récupération avant mise à jour, vérifiez une archive et restaurez les données.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "56956d1c991e"
translatedFrom: "225ea26d73c0"
---

## Contenu des sauvegardes {#何が保存されるか}

Les sauvegardes planifiées incluent les PDF et SVG originaux conservés à long terme. Si vous supprimez les fichiers actifs, les sauvegardes existantes les conservent jusqu’à leur expiration.

| Type | Contenu | Usage |
| --- | --- | --- |
| **Sauvegarde périodique** | Base de données SQLite et ZIP d’entrée référencés par les révisions actives, les brouillons et les aperçus en cours, PDF et SVG conservés à long terme dans les projets | Protéger la base de données, les projets et les documents en cours de modification |
| **Point de récupération avant mise à jour** | SQLite juste avant la mise à jour, stockage complet de l’application et informations sur la version précédente | Enquêter sur un échec et restaurer l’état antérieur |
| **Sauvegarde distincte de la configuration de l’hôte** | Fichiers tels que `/etc/latex-renderer/`, clés privées, certificats TLS et état d’Akebi | Reconstruire l’hôte après une panne |

- Dans l’aperçu de la restauration, `finalFiles` compte chaque fichier une seule fois.
- Après restauration d’une sauvegarde périodique, ouvrez le projet dans l’éditeur pour régénérer son aperçu. Les sorties des tâches temporaires et les caches de travail sont exclus.
- Protégez séparément la configuration, les certificats et la clé de déchiffrement (identité age). **Conservez les sauvegardes chiffrées et la clé dans des emplacements sûrs et distincts pour éviter qu’un seul incident n’entraîne leur perte simultanée.**

## Créer une sauvegarde manuellement {#手動で作成する}

1. Connectez-vous en tant que propriétaire et ouvrez **[Administration → Sauvegardes](/admin/backups/)**.
2. Choisissez **Créer une sauvegarde** et confirmez. Consultez l’heure et la taille sous **Dernière sauvegarde**.
3. Par défaut, le serveur vérifie automatiquement chaque nouvelle sauvegarde s’il dispose de la clé de déchiffrement. Pour relancer la vérification, choisissez **Vérifier la dernière sauvegarde**. Consultez l’heure sous **Dernière vérification réussie**. Sous **Sauvegardes conservées**, vérifiez la date de création de la sauvegarde marquée **Vérifiée**.
4. Sous **Prochain nettoyage**, consultez les dates des sauvegardes à supprimer. Avant d’enregistrer les limites, vérifiez les dates sous **Sauvegardes à supprimer** et **Sauvegardes à conserver**.

### Créer et vérifier depuis la ligne de commande {#コマンドで作成-検証する}

Configurez la clé Admin API d’un propriétaire sur votre client, puis demandez la sauvegarde.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

La page d’administration et le terminal indiquent les prochains horaires de sauvegarde, de vérification et de nettoyage du système prévus par systemd. [Changements d’autorisations depuis v1.12.2 Stable](/fr/docs/updates/#permission-changes)

Les propriétaires voient le motif sur la page des sauvegardes et dans les notifications ouvertes. L’échec reste visible pendant l’attente et la sauvegarde suivante, puis disparaît en cas de réussite. La prochaine heure de démarrage automatique apparaît si elle est connue.

| Champ | Signification |
| --- | --- |
| `insufficient_space` | L’espace libre était insuffisant. |
| `timeout` | Le délai de sauvegarde a été dépassé. |
| `mismatch` | La comparaison a révélé une différence. |
| `key` | La clé de sauvegarde a posé problème. |
| `conflict` | Une autre opération est entrée en conflit avec la sauvegarde. |
| `data_growth` | Le volume de données a augmenté pendant la sauvegarde. |
| `other` | La sauvegarde a échoué pour une autre raison. |

Pour relancer la vérification, exécutez `n624-latex admin backup verify`. Avec `n624-latex admin backup status`, vérifiez le nom du fichier et l’heure dans `latestVerification`. Le serveur enregistre la sauvegarde dans `BACKUP_DIRECTORY`, par défaut `/var/lib/latex-renderer/backups`. Avec un ancien client dépourvu de la commande `backup`, utilisez la page d’administration ci-dessus.

Dans la section **Capacité et délais** de la configuration du serveur, choisissez chaque jour à 02:15 (par défaut), toutes les 12 heures à 02:15 et 14:15 ou chaque dimanche à 02:15. Les heures suivent le fuseau horaire du serveur.

Lors de la première installation, l’assistant peut créer la première sauvegarde et proposer des limites de conservation selon sa taille et l’espace libre. Vérifiez et confirmez les limites et la liste de suppression pour activer le nettoyage. Vous pouvez aussi terminer la configuration et revenir à cette étape plus tard. Pour une installation non interactive, utilisez [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention).

`n624-latex admin backup retention` affiche la planification configurée, les limites proposées et le plan de conservation local actuel. Indiquez ensemble `--max-age-days`, `--max-generations` et `--max-total-bytes` pour prévisualiser la liste de suppression et les avertissements. Après vérification, utilisez `backup retention set` avec les mêmes limites, le `previewToken` renvoyé dans `--preview-token`, `--reason` et `--yes`. Après une mise à niveau, les règles existantes attendent aussi cette confirmation. Celle-ci lance un nettoyage immédiat, puis un nettoyage après chaque sauvegarde réussie. L’archive la plus récente et la dernière dont la restauration a été vérifiée sont protégées. Les copies envoyées ailleurs suivent leur propre politique de conservation.

Pour laisser de l’espace libre à d’autres tâches, ouvrez **Capacité et délais** → **Paramètres avancés** dans la configuration du serveur et définissez en octets les réserves de l’espace de travail et de la destination des sauvegardes. Les deux valent `0` par défaut et s’ajoutent à l’espace estimé. Si les deux emplacements partagent un système de fichiers, la vérification additionne les deux estimations et utilise la plus grande réserve. Les réglages s’appliquent dès la prochaine sauvegarde. Les options correspondantes de `sudo n624-latex server config` figurent dans la [référence de configuration du serveur](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Vérifier sur un autre hôte {#別のホストで検証する}

1. Copiez le fichier `.tar.age` sur un hôte Linux de vérification. Prévoyez GNU `tar`, `age`, une version prise en charge de Node.js (24 ou 26) avec `node:sqlite` et la clé de déchiffrement. Pour un stockage durable, conservez l’archive et la clé séparément.
2. [Téléchargez, vérifiez et extrayez la distribution du serveur](/fr/docs/self-hosting/#v1-6-9をダウンロードして検証) correspondant à la version ayant créé la sauvegarde. Adaptez `asset=` à `version=`. Indiquez cette version dans le premier `version=`, affectez à `release_dir` le dossier extrait et exécutez le script de la distribution.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

Le message `restore_test.completed` confirme la fin de la vérification. Le test vérifie la cohérence de SQLite et des ZIP d’entrée extraits dans un espace temporaire. Pour les sauvegardes récentes, `application.version` et `application.commit` identifient la version qui a créé la sauvegarde. Pour les anciennes sauvegardes avec `application: null`, recherchez dans vos notes la version utilisée à l’époque. Pour vérifier une sauvegarde externalisée, récupérez-la depuis son lieu de stockage.

- `projectFinalArtifactCount` — PDF et SVG conservés à long terme dans les projets

## v1.7.2 Garder une copie {#save-172}

Après la première mise à jour vers la v1.7.3, copiez le point vérifié de la v1.7.2 hors du répertoire soumis au nettoyage automatique avant de poursuivre. Par défaut, deux points sont conservés. Remplacez `POINT_ID` par l’identifiant de `release.version = 1.7.2`.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## Examiner un point de récupération après un échec {#更新失敗後の復旧点を確認する}

Si `RECOVERY_REVIEW_REQUIRED` apparaît après l’échec d’une mise à jour, vérifiez l’état du point de récupération avec les privilèges d’administration.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Consulter l’état avec les anciennes versions
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Avant le contrôle préalable)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Recoupez l’identifiant du point (`POINT_ID`), les versions de l’application et du programme de mise à jour, le schéma de la base et l’état des services. Si une restauration des données est nécessaire, préservez d’abord l’archive et la configuration actuelle dans un autre emplacement.
2. Exécutez `acknowledge` uniquement après avoir vérifié que la restauration des données est inutile et que vous pouvez lever la protection du point.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Avant le contrôle préalable)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` clôt l’examen et redémarre les services si les conditions sont remplies. Pour restaurer les données, gardez le point protégé et suivez la procédure ci-dessous.

## Restaurer les données {#データを復旧する場合}

**Restaurer une sauvegarde**

`sudo n624-latex server setup --cui`

Utilisez uniquement une archive locale provenant d’un emplacement de confiance. Le déchiffrement avec `age` et le contrôle d’intégrité ne prouvent pas qui a créé l’archive.

Remplace la base, les comptes, les tâches et les entrées. Les modifications ultérieures et les fichiers hors sauvegarde seront perdus. Sur le serveur, indiquez le nom d’une sauvegarde locale de la même version. Vérifiez `lostOrChanged` et remplacez `ID` par la valeur de `approval`. Après interruption, lancez `recover`. Vérifiez les accès avant de lever le blocage.

`server restore` remplace `storage/fonts/` par les polices enregistrées et vérifiées de la même sauvegarde que la base de données. Pour une ancienne sauvegarde sans polices, l’aperçu indique `restoreFonts: false` et les polices actuelles sont conservées.

Si le résultat indique `fontsourcePaused: true`, certains relevés du premier contrôle peuvent manquer. Seuls les téléchargements et les mises à jour depuis Fontsource sont suspendus. Les polices et les documents restaurés restent utilisables.

Des enregistrements créés après la sauvegarde peuvent manquer. Si aucune trace ne subsiste pour une version d’un fichier, le prochain téléchargement validé par le contrôle comptera comme le premier. Toutes les empreintes conservées doivent toujours correspondre.

Dans l’administration, ouvrez [Polices](/admin/fonts/) et vérifiez les fichiers conservés ou exécutez `n624-latex admin system preview-fontsource`. Après un contrôle réussi, confirmez une seule fois dans la même interface. En ligne de commande, utilisez `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` avec le jeton reçu. Tout écart bloque la confirmation.

`BACKUP_INPUT_UNAVAILABLE` — La tâche a été annulée car ses données d’entrée ne figuraient pas dans la sauvegarde.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Les modifications apportées depuis la sauvegarde seront perdues. Cette version ne permet pas de rétablir uniquement l’application. Répétez la restauration sur un hôte de test avant de l’appliquer en production.

1. **Identifiez la cible et conservez l’état actuel.** Identifiez l’archive et la version de l’application compatible avec son schéma. Avant toute intervention en production, conservez séparément la base, le stockage et la configuration actuels.
2. **Arrêtez les services.** Sous le verrou administratif partagé, arrêtez tous les services et minuteurs qui écrivent dans la base ou le stockage pour éviter les conflits avec les mises à jour ou le nettoyage.
3. **Extrayez et vérifiez.** Déchiffrez et extrayez l’archive dans un dossier privé vide, puis vérifiez son intégrité. Pour un point de mise à jour, comparez également `summary.json`, géré par root, avec le manifeste interne.
4. **Restaurez un même instant.** SQLite et le stockage des entrées et sorties doivent provenir du **même point de récupération**. Pour une sauvegarde périodique, replacez chaque ZIP à l’emplacement `storage_key` vérifié indiqué par la base restaurée. Respectez les versions, fichiers de configuration, propriétaires et permissions correspondants. Restaurez chaque fichier de `projectFinalArtifacts` au chemin vérifié `storagePath` sous la racine du stockage.
5. **Restaurez les polices enregistrées.** Restaurez chaque police de `manifest.fonts` au chemin vérifié `storagePath`, relatif à la racine du stockage. Appliquez le même propriétaire et les mêmes permissions que pour les autres fichiers stockés. Pour une ancienne sauvegarde sans polices, laissez `storage/fonts/` intact.
6. **Démarrez et vérifiez.** Testez la connexion, la conversion d’un projet enregistré, le téléchargement des résultats et la création d’une nouvelle sauvegarde. Si l’exportation d’audit s’arrête en raison d’une divergence de position, suivez la [récupération des journaux d’audit](/fr/docs/reference/#監査ログの復旧).

Consultez le [format et les contrôles des sauvegardes d’exploitation](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) ainsi que la [conception des points de récupération avant mise à jour](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).

## Clés de signature des tickets {#ticket-keys}

La restauration conserve les clés du serveur cible et la date de fin de révocation la plus tardive des deux bases.
