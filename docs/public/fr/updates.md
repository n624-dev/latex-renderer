---
slug: updates
category: Auto-hébergement
title: Mettre à jour le serveur ou revenir à la version précédente
description: Appliquez une version stable, vérifiez le résultat et choisissez une procédure de récupération en cas d’échec.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Avant la mise à jour {#更新する前に}

| Élément à modifier | Où intervenir |
| --- | --- |
| Application du serveur | **Administration → Mises à jour** |
| Version ou langues de TeX Live | **Administration → Environnement TeX**. Consultez [Modifier l’environnement TeX](/fr/docs/self-hosting/#tex環境の初期設定). |
| Paquet APT local `n624-latex` | [Mettre à jour le paquet APT](/fr/docs/client/#apt-版の更新) |

[≤ v1.6.9](/fr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Créez et vérifiez une sauvegarde chiffrée](/fr/docs/backups/#手動で作成する).
2. Choisissez un moment où peu de conversions sont en cours.
3. Laissez le mode de maintenance sur `normal`. Le programme de mise à jour arrête et démarre les services nécessaires et effectue une conversion de test.

## Avant la mise à niveau (v1.7.4–v1.7.8) {#update-preflight}

1. Installez [`n624-latex`](/fr/docs/client/#debian-ubuntu-の-apt-パッケージ) depuis le dépôt APT signé. L’installation du paquet seule ne modifie pas le serveur. [Préparer le serveur](/fr/docs/self-hosting/#準備するもの)
2. Exécutez `sudo /usr/bin/n624-latex server update-preflight` puis `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` en remplaçant `VERSION` par la version publiée souhaitée.
3. Une fois l’Updater actif, appliquez la même [`VERSION`](#正式版を適用する) à l’application. Le mode **Vérifier et notifier uniquement** reste sélectionné jusqu’à ce que vous réactiviez l’application automatique.

Le contrôle préalable enregistre automatiquement les outils installés séparément si l’exécutable de Node.js et l’intégralité du paquet Corepack correspondent aux archives officielles indiquées. Pour les autres versions prises en charge ou si le serveur est hors ligne, [enregistrez manuellement les outils vérifiés](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools), puis relancez le contrôle. Si le contrôle préalable ne peut pas réutiliser la version requise de GitHub CLI, le serveur doit avoir accès à GitHub Releases pour la télécharger.

## Versions antérieures

Vérifiez la version active d’Updater après chaque étape.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Garder une copie · v1.7.2](/fr/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [étapes ci-dessus](#update-preflight)

## Si la mise à jour s’interrompt {#更新が失敗した場合}

Consultez l’identifiant de l’opération et l’étape en échec dans le journal détaillé.

- Sur l’ancienne page, `Release vX has no latex-renderer-server-X.tar.gz asset` indique qu’un contrôle préalable est nécessaire. Après une tentative d’installation, vérifiez que la recherche de mises à jour aboutit.
- `Update preflight paused.` Si le contrôle s’interrompt, terminez les opérations ou la restauration demandée et relancez-le. Si un outil est signalé, réparez-le ou réinstallez-le depuis un paquet de confiance avant de réessayer.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Vérifiez si une maintenance est en cours et repassez au mode `normal` avant de lancer la mise à jour.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Suivez la procédure pour [examiner le point de récupération après un échec](/fr/docs/backups/#更新失敗後の復旧点を確認する).

## Appliquer une version stable {#正式版を適用する}

1. Connectez-vous en tant que propriétaire et ouvrez **Administration → Mises à jour** (`/admin/updates/`).
2. À chaque mise à jour, saisissez la version cible exacte et sélectionnez **Rechercher des mises à jour**. Saisissez-la à nouveau juste avant l’application et vérifiez-la dans la boîte de dialogue.
3. Sélectionnez **Télécharger, vérifier et mettre à jour**, indiquez le motif du changement et sélectionnez **Lancer la mise à jour**.
4. Notez l’**identifiant de l’opération** et vérifiez que l’état indique qu’elle s’est terminée avec succès.
   - Si l’application est à jour mais que le programme de mise à jour doit changer, consultez le résultat de la même opération et les détails du programme.
   - L’opération continue même si vous fermez le navigateur. Si une erreur `502` apparaît lors d’un redémarrage, attendez la reconnexion de l’interface.
5. Connectez-vous dans un autre navigateur ou une fenêtre privée. Convertissez un document représentatif, vérifiez le téléchargement du PDF et les versions de l’application et du programme de mise à jour.

## Notifications et mises à jour automatiques {#通知と自動更新}

La politique de mise à jour permet de choisir entre la vérification avec notification (par défaut) et l’application automatique après vérification.

- Seules les versions stables sont appliquées automatiquement.
- Pour tester une version candidate dans un environnement de test dédié, indiquez son étiquette publiée au format `vX.Y.Z-rc.N`.

## Revenir à la version précédente {#前の版へ戻す}

Cette version ne permet pas de rétablir uniquement l’application. Restaurez la base de données et tout le stockage à partir du point de récupération vérifié précédant la mise à jour, avec la version dont la provenance est attestée et qui figure dans le manifeste du point de récupération. [restauration des données](/fr/docs/backups/#データを復旧する場合)

La valeur maximale de `schema_migrations.version` doit correspondre au numéro du dernier fichier de `deploy/migrations` de cette version (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Ces versions prennent en charge les avis de sécurité signés de TeX. Supprimez les éventuelles dérogations du Runtime pour la v1.7.2 encore présentes. Image Manager lèvera toute suspension en cours après une nouvelle vérification. La suspension peut se poursuivre tant qu’aucun catalogue d’avis n’est publié. Dans ce cas, elle prend fin après la publication ou la mise à jour vers la v1.8 ou une version ultérieure.

Uniquement pour **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, conservez le Runtime à l’aide de dérogations de configuration et enregistrez la sortie de `--record-recovery-pause` dans le journal de récupération.

Consultez [Migration et récupération d’anciennes versions](/fr/docs/reference/#旧版からの移行と特殊復旧) et la [spécification et la politique de conservation du programme de mise à jour](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
