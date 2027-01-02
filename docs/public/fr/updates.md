---
slug: updates
category: Auto-hébergement
title: Mettre à jour le serveur ou revenir à la version précédente
description: Appliquez une version stable, vérifiez le résultat et choisissez une procédure de récupération en cas d’échec.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "6918bb6068f1"
translatedFrom: "ca25b516d907"
---

## Changements d’autorisations depuis v1.12.2 Stable {#permission-changes}

Deux autorisations facultatives concernent uniquement le téléchargement et l’enregistrement de vos polices privées. Les polices partagées et celles d’autrui sont exclues. Désactivées par défaut, elles ne s’ajoutent pas automatiquement aux consentements existants, aux anciens droits `mcp` ni aux clés lors d’une mise à jour, reconnexion ou rotation de clé.

- Pour Remote MCP et le MCP public, reconnectez-vous, cochez **Autoriser le téléchargement et l’enregistrement de polices personnelles** (`mcp:fonts:prepare`) sur la page de consentement de Renderer, confirmez et actualisez la liste des outils.
- `render:fonts:prepare` — Local MCP pourra récupérer et enregistrer uniquement les polices privées du titulaire de la clé. Si la case reste décochée, l’outil sera masqué dans la liste. Tant que l’outil est indisponible, cette autorisation reste masquée dans le formulaire web de création de clés. L’outil exige aussi `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`. La rotation, les mises à jour et la reconnexion ne l’ajoutent pas aux clés existantes.

Sans ce choix, l’outil restera masqué même après sa publication. Seul le choix est enregistré.

Les administrateurs peuvent enregistrer tous les réglages des polices externes en une seule requête à l’API d’administration. Les téléchargements et l’accès des utilisateurs ordinaires sont désactivés par défaut, même sur les serveurs existants. Seul Google Fonts est présélectionné. L’enregistrement ne lance aucun téléchargement ni aucune mise à jour automatique.

Pour l’administration du serveur, seul `backup request` peut désormais lire quatre propriétés de `latex-renderer-backup.timer` (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) pour afficher la prochaine sauvegarde automatique. Il ne peut ni modifier les minuteries, ni en consulter d’autres, ni lister les tâches. Les anciennes règles peuvent masquer l’horaire.

Après le démarrage, `latex-renderer-ingress-completion.service` vérifie la récupération HTTPS. La seule exception en écriture est `/etc/latex-renderer/installation-transaction`. Les utilisateurs ne gagnent aucun droit.

## Avant la mise à jour {#更新する前に}

Dans [Administration](/admin/fonts/), choisissez les sources et consultez les polices partagées et le résultat de la dernière mise à jour. Consultez votre espace utilisé dans [Polices](/app/fonts/).

Ouvrez le menu en fin de ligne pour désactiver ou supprimer une police partagée. Dépliez son nom pour voir pourquoi les mises à jour automatiques sont désactivées. Les polices ajoutées manuellement ne sont pas mises à jour automatiquement.

Vous pouvez ajouter des fichiers même si les téléchargements sont désactivés. L’espace utilisé par le compte inclut les réservations en cours. Le quota restant ne garantit pas d’espace libre sur le disque.

Un administrateur autorise les téléchargements depuis la source. Le propriétaire active la cible et les mises à jour normales hebdomadaires. Les contrôles de sécurité sont automatiques. Les versions épinglées et les pauses après restauration sont conservées.

Si une mise à jour a été annulée en raison d’un changement d’emplacement de stockage, ce motif figure dans l’historique.

La mise à jour réussie reste dans l’historique. Si la version a été supprimée, l’historique indique que vous ne pouvez plus y revenir.

Les anciennes versions restent protégées tant que 30 jours consécutifs ne se sont pas écoulés sans référence. Le serveur vérifie que la création, le contrôle et la publication de l’archive sont terminés et que la sauvegarde a fini de lire les polices. La même archive doit avoir été vérifiée avec succès dans la génération actuelle.

La suppression n’attend pas la fin du transfert. Les échecs de transfert sont toujours signalés.

Même si l’historique est abrégé, chaque cible peut afficher le dernier motif de report enregistré et l’heure du contrôle. L’état actuel des sauvegardes reste inconnu. Sans enregistrement, on ne peut conclure ni à un report ni à la sécurité du retrait.

La commande affiche jusqu’à 10 cibles et les 10 dernières opérations de chacune. La valeur fixe du retrait des anciennes versions ne renseigne pas sur son fonctionnement réel.

`n624-latex admin system font-updates --format text`

Choisissez une cible existante qui vous appartient. Cet exemple active la cible et les mises à jour normales hebdomadaires et désactive les mises à jour de sécurité. Les trois options sont désactivées par défaut. Remplacez l’identifiant, la révision et le motif. En cas de conflit, relisez les paramètres. L’enregistrement ne lance aucune mise à jour. Seules les mises à jour ordinaires hebdomadaires peuvent se lancer automatiquement. Pour enregistrer, vous devez disposer de `admin:system:write`.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Élément à modifier | Où intervenir |
| --- | --- |
| Application du serveur | **Administration → Mises à jour logicielles** |
| Version ou langues de TeX Live | **Administration → Environnement TeX**. Consultez [Modifier l’environnement TeX](/fr/docs/self-hosting/#tex環境の初期設定). |
| Paquet APT local `n624-latex` | [Mettre à jour le paquet APT](/fr/docs/client/#apt-版の更新) |

[≤ v1.6.9](/fr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Créez et vérifiez une sauvegarde chiffrée](/fr/docs/backups/#手動で作成する).
2. Choisissez un moment où peu de conversions sont en cours.
3. Laissez le mode de maintenance sur `normal`. Le programme de mise à jour arrête et démarre les services nécessaires et effectue une conversion de test.

## Avant la mise à niveau (v1.7.4–v1.7.8) {#update-preflight}

1. Installez [`n624-latex`](/fr/docs/client/#debian-ubuntu-の-apt-パッケージ) depuis le dépôt APT signé. L’installation du paquet seule ne modifie pas le serveur. [Préparer le serveur](/fr/docs/self-hosting/#準備するもの)
2. Exécutez `sudo /usr/bin/n624-latex server update-preflight` puis `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` en remplaçant `VERSION` par la version publiée souhaitée.
3. Une fois l’Updater actif, appliquez la même [`VERSION`](#正式版を適用する) à l’application. Si les mises à jour automatiques étaient activées, la vérification préalable les suspend jusqu’à la mise à jour réussie de l’application et de l’Updater. Enregistrer la politique ou revenir manuellement en arrière annule la reprise.

Le contrôle préalable enregistre automatiquement les outils installés séparément si l’exécutable de Node.js et l’intégralité du paquet Corepack correspondent aux archives officielles indiquées. Pour les autres versions prises en charge ou si le serveur est hors ligne, [enregistrez manuellement les outils vérifiés](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools), puis relancez le contrôle. Si le contrôle préalable ne peut pas réutiliser la version requise de GitHub CLI, le serveur doit avoir accès à GitHub Releases pour la télécharger.

## Versions antérieures {#旧版からの更新}

Vérifiez la version active d’Updater après chaque étape.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Garder une copie, v1.7.2](/fr/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [étapes ci-dessus](#update-preflight)

## Si la mise à jour s’interrompt {#更新が失敗した場合}

La page affiche **Étape en échec** ou **Dernière étape confirmée**, la cause, la version actuelle et les actions possibles. Sous **Journal détaillé**, vous pouvez consulter et copier l’identifiant de l’opération, l’erreur technique et le journal.

- Sur l’ancienne page, `Release vX has no latex-renderer-server-X.tar.gz asset` indique qu’un contrôle préalable est nécessaire. Après une tentative d’installation, vérifiez que la recherche de mises à jour aboutit.
- `Update preflight paused.` Si le contrôle s’interrompt, terminez les opérations ou la restauration demandée et relancez-le. Si un outil est signalé, réparez-le ou réinstallez-le depuis un paquet de confiance avant de réessayer.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Vérifiez si une maintenance est en cours et repassez au mode `normal` avant de lancer la mise à jour.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** Suivez la procédure pour [examiner le point de récupération après un échec](/fr/docs/backups/#更新失敗後の復旧点を確認する).

## Appliquer une version stable {#正式版を適用する}

1. Connectez-vous en tant que propriétaire et ouvrez **Administration → Mises à jour logicielles** (`/admin/updates/`).
2. Sélectionnez **Rechercher des mises à jour**. La vérification cherche seulement une version plus récente. Actualiser la liste peut lancer une mise à jour automatique.
3. Choisissez la version proposée ou utilisez **Indiquer une version** pour saisir et vérifier la version exacte. Vérifiez la cible, indiquez le motif et choisissez **Télécharger, vérifier et mettre à jour**.
4. Suivez les étapes et le temps écoulé jusqu’à ce que l’état soit **Terminé avec succès**. L’identifiant de l’opération figure à côté du temps écoulé.
   - Si l’application est à jour mais que le programme de mise à jour doit changer, consultez le résultat de la même opération et les détails du programme.
   - L’opération continue même si vous fermez le navigateur. Si une erreur `502` apparaît lors d’un redémarrage, attendez la reconnexion de l’interface. D’ici là, la page conserve la dernière progression confirmée.
   - Si le programme de mise à jour qui exécute l’opération n’enregistre pas encore les étapes, seuls l’état et le journal apparaissent. Les mises à jour et retours en arrière de l’environnement TeX dans l’administration affichent leur progression de la même façon.
   - Si la réponse s’est perdue, un autre propriétaire ou le service de mise à jour automatique a pu lancer l’opération affichée. Vérifiez la version actuelle et le journal avant de réessayer.
5. Connectez-vous dans un autre navigateur ou une fenêtre privée. Convertissez un document représentatif, vérifiez le téléchargement du PDF et les versions de l’application et du programme de mise à jour.

Exécutez `n624-latex admin update status --json` pour consulter dans `toolchain.node` la version de Node.js utilisée par l’Updater en cours d’exécution et les versions majeures prises en charge. `toolchain.corepack` indique la version de Corepack installée, ou `null` si elle ne peut pas être déterminée.

### Proxys inverses autonomes lors de la mise à jour depuis v1.7.2–v1.10.x {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

L’Updater de l’application ne modifie pas les règles de proxy installées. La Renderer API mise à jour transmet à la passerelle autonome les requêtes d’environnement, de comparaison de PDF et de téléchargement ponctuel de Source que les proxys de v1.7.2 envoient encore au port 3100. Ce chemin accepte 120 requêtes par minute, avec une rafale de 20, par adresse cliente, puis renvoie HTTP `429`.

Avec les règles de proxy jusqu’à la version v1.10.x incluse, l’API Renderer transmet aussi les requêtes de polices. Conservez `Content-Length` lors des envois.

Si le tableau de bord ou la page Système de l’administration, `n624-latex admin system status` ou l’état du système dans l’Admin API indique que **la configuration du proxy inverse est obsolète**, actualisez les règles. Si l’assistant gère l’accès, y compris avec Akebi LAN HTTPS, relancez `sudo /usr/bin/n624-latex server setup --web --ingress` et appliquez les réglages vérifiés.

Si vous gérez vous-même Nginx, Caddy ou Apache, reprenez les règles correspondantes de l’exemple `deploy/reverse-proxy/` de la nouvelle version, validez la configuration et rechargez le proxy. Les nouvelles règles envoient `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` et `/api/v1/sources/downloads/*` directement à `127.0.0.1:3105`. Conservez le nom d’hôte, les réglages TLS et les contrôles d’accès.

## Notifications et mises à jour automatiques {#通知と自動更新}

La politique de mise à jour permet de choisir entre la vérification avec notification (par défaut) et l’application automatique après vérification.

- Seules les versions stables sont appliquées automatiquement.
- Lorsqu’une mise à jour automatique démarre, son service systemd attend qu’elle se termine. Il réussit une fois l’application et l’Updater basculés, et consigne un échec si la mise à jour s’arrête ou échoue.
- Pour tester une version candidate dans un environnement de test dédié, indiquez son étiquette publiée au format `vX.Y.Z-rc.N`.

## Revenir à la version précédente {#前の版へ戻す}

Cette version ne permet pas de rétablir uniquement l’application. Restaurez la base de données et tout le stockage à partir du point de récupération vérifié précédant la mise à jour, avec la version dont la provenance est attestée et qui figure dans le manifeste du point de récupération. [restauration des données](/fr/docs/backups/#データを復旧する場合)

La valeur maximale de `schema_migrations.version` doit correspondre au numéro du dernier fichier de `deploy/migrations` de cette version (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Ces versions prennent en charge les avis de sécurité signés de TeX. Supprimez les éventuelles dérogations du Runtime pour la v1.7.2 encore présentes. Image Manager lèvera toute suspension en cours après une nouvelle vérification. La suspension peut se poursuivre tant qu’aucun catalogue d’avis n’est publié. Dans ce cas, elle prend fin après la publication ou la mise à jour vers la v1.8 ou une version ultérieure.

Uniquement pour **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)**, conservez le Runtime à l’aide de dérogations de configuration et enregistrez la sortie de `--record-recovery-pause` dans le journal de récupération.

Tant que v1.7.2 est active, la vérification des avis de sécurité TeX signés, la protection à l’activation, les correctifs et nouvelles tentatives automatiques ainsi que la vérification automatique des images sont suspendus. Évitez **Rechercher la dernière version**, **Appliquer les modifications** et le retour arrière de l’environnement TeX. Ces opérations manuelles peuvent remplacer la Runtime sans vérification signée.

Pour rétablir la protection, passez à la v1.8 ou ultérieure. Avec les v1.7.3–v1.7.8, la suspension peut durer jusqu’à la publication d’un catalogue d’avis. Le résultat de la nouvelle vérification s’affiche dans **Administration → Environnement TeX**. Image Manager compare la Runtime active au point de contrôle signé actuel. S’il ne peut pas remplacer sans risque une Runtime concernée, la conversion continue et un avertissement s’affiche. Les mises à jour de sécurité automatiques réessaient si elles sont activées.

La création et l’exécution des Runtimes TeX reposent sur la confiance accordée au compte du worker et à son démon Docker rootless. La conversion utilise ce même démon. Si le compte ou le démon est compromis, les preuves de correctifs signés qu’Image Manager en a tirées ne sont donc plus fiables non plus. Un builder appartenant à Image Manager est prévu dans [l’issue #553](https://github.com/n624-dev/latex-renderer/issues/553).

Consultez [Migration et récupération d’anciennes versions](/fr/docs/reference/#旧版からの移行と特殊復旧) et la [spécification et la politique de conservation du programme de mise à jour](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md).
