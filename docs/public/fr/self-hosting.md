---
slug: self-hosting
category: Auto-hébergement
title: Administrer LaTeX Renderer sur son serveur
description: Choisissez une configuration compatible, préparez l’hôte et installez le service avec ses mises à jour et sauvegardes.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "342b66711416"
translatedFrom: "c6bf33bd1db8"
---

## Options d’installation {#現在の提供状況}

Pour mettre en place un serveur, installez le [paquet APT](/fr/docs/client/#debian-ubuntu-の-apt-パッケージ) et exécutez l’assistant. Il configure HTTPS, la méthode de connexion et le premier propriétaire.

### Étapes de la première installation {#初回導入の順序}

1. **Préparez le serveur.** Vérifiez les [systèmes et modes d’accès compatibles](#対応する構成) et [installez Docker Engine et Nginx](#準備するもの).
2. **Installez le paquet APT.** Suivez les [instructions pour Debian et Ubuntu](/fr/docs/client/#debian-ubuntu-の-apt-パッケージ) pour installer `n624-latex`.
3. **Configurez le serveur.** Depuis un compte de déploiement non root, exécutez `sudo /usr/bin/n624-latex server setup --plan`. Réglez les prérequis manquants et poursuivez avec la [configuration dans le navigateur](/fr/docs/server-setup/#ブラウザで開く).
4. **Créez votre premier PDF.** Ouvrez l’URL HTTPS configurée, [connectez-vous et convertissez un document de test](#導入完了の確認). L’assistant prépare le premier environnement TeX.

Pour un serveur existant, consultez [Mettre à jour depuis l’administration](/fr/docs/updates/). Pour installer depuis une archive tar, suivez les [instructions manuelles](#v1-6-9をダウンロードして検証).

## HTTPS automatique sur le réseau local {#lan-内の自動-https}

**Akebi** permet de configurer une URL HTTPS dérivée de l’IP privée du serveur. Vous pouvez commencer avec le service de certificats partagé. Consultez [Utiliser HTTPS sur le réseau local avec Akebi](/fr/docs/lan-https/).

## Configurations prises en charge {#対応する構成}

APT permet une nouvelle installation sur un seul hôte équipé de `systemd` et exécutant Debian 12 ou 13, ou Ubuntu 24.04 ou 26.04, en amd64 ou arm64. La compilation LaTeX utilise Docker sans privilèges root sous un compte dédié.

| Mode de déploiement (`DEPLOYMENT_MODE`) | Point d’entrée | Méthodes de connexion |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache ou HTTPS sur le réseau local (Akebi) | Mots de passe locaux, OIDC ou les deux |
| `cloudflare` | Cloudflare Tunnel et un Worker | Cloudflare Access ou authentification native (mots de passe, OIDC ou les deux) |

- **OIDC.** Permet d’utiliser le fournisseur d’identité (IdP) de votre organisation.
- **Cloudflare Access.** Préparez une application Access pour les utilisateurs dans Cloudflare.
- **Mots de passe locaux.** Inscrivez les utilisateurs depuis l’administration du serveur sans IdP externe.
- **Mots de passe et OIDC.** Activez les deux avec l’authentification native et `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` et `AUTH_OIDC_ENABLED=true`. Pour les anciennes configurations à méthode unique, utilisez `AUTH_MODE`.

## Préparer le serveur {#準備するもの}

Installez les outils privilégiés depuis des paquets de confiance dans des répertoires où seul root peut écrire. Si vous avez installé [Node.js 24/26 et Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) séparément, enregistrez-les avant la configuration initiale. Pour une mise à niveau, suivez les [instructions du contrôle préalable](/fr/docs/updates/#update-preflight).

Prévoyez 4 Gio libres pour l’Updater. Pour envoyer les sauvegardes, faites pointer `BACKUP_UPLOAD_EXECUTABLE` vers un programme de confiance situé hors de `/usr/local/bin`.

- **Compte de travail.** Connectez-vous avec un compte non root et exécutez les commandes de configuration avec `sudo`.
- **Disque.** La vérification initiale exige **au moins 5 Gio libres** sur chaque système de fichiers qui contient `/opt` ou `/var/lib`. Prévoyez de l’espace supplémentaire pour les images TeX, les versions, les résultats et les sauvegardes chiffrées.
- **Docker Engine.** Installez Docker Engine et `docker-ce-rootless-extras` depuis le dépôt officiel. L’assistant configure Docker sans privilèges root pour la compilation. Consultez les instructions officielles pour [Debian](https://docs.docker.com/engine/install/debian/) ou [Ubuntu](https://docs.docker.com/engine/install/ubuntu/).
- **Nginx.** Installez-le avec `sudo apt install nginx`. Une nouvelle installation APT vérifie sa présence même si vous exposez le service via Caddy, Apache ou Cloudflare.
- **Accès et TLS.** Pour votre propre HTTPS, préparez le nom d’hôte, le certificat et la clé privée, et libérez l’adresse et le port nécessaires au HTTPS intégré. Pour Cloudflare, préparez le Tunnel, le DNS et le Worker. Consultez les [conditions pour HTTPS sur le réseau local](#lan-内の自動-https).
- **Identifiants**
  - OIDC nécessite l’URL de l’émetteur, l’identifiant et le secret du client ainsi que le `subject` stable du premier propriétaire.
  - Cloudflare Access nécessite les informations de l’application Access et le `subject` du propriétaire.
  - Pour les mots de passe, préparez le nom de connexion et le mot de passe initial du propriétaire.
- **Connectivité sortante.** Le serveur doit pouvoir accéder en HTTPS à GitHub Releases et Attestations, GHCR (`ghcr.io`), aux archives TeX Live et aux dépôts de paquets Debian ou Ubuntu.
- **Paquet APT.** Node.js est inclus. Consultez les [instructions APT](/fr/docs/client/#debian-ubuntu-の-apt-パッケージ).

## Vérifier l’installation {#導入完了の確認}

1. Ouvrez `/admin/` sur l’URL HTTPS configurée et connectez-vous avec le propriétaire inscrit pendant l’installation.
2. Ouvrez `/app/` à la même adresse, sélectionnez le [`main.tex` d’exemple](/fr/docs/#最短でpdfを作る) et cliquez sur **Convertir en PDF**.
3. Ouvrez le PDF sur la page de résultats et vérifiez qu’il affiche le texte de l’exemple.

> [!DETAILS] Vérifications supplémentaires des services et des sorties
>
> Les administrateurs peuvent tester une conversion via l’URL publique. La clé d’API émise pour le test est révoquée immédiatement après.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Vous pouvez aussi vérifier l’accès d’un utilisateur ordinaire, les guides publics, les langues et l’image indiquées dans l’environnement TeX ainsi que les sorties que vous utilisez régulièrement, comme les documents en japonais ou les SVG.

### Inscrire des utilisateurs et émettre des clés {#利用者と-api-キーの発行}

Lorsque vous pouvez vous connecter en tant que propriétaire à `/admin/`, inscrivez les utilisateurs. Si plusieurs modes de connexion sont proposés, choisissez-en un d’abord.

- Pour une connexion par mot de passe, saisissez au moins 12 caractères ou choisissez **Générer un mot de passe**. Utilisez **Copier** et conservez le mot de passe généré en lieu sûr avant de créer le compte. Vous ne pourrez plus le consulter ensuite.
- **Cloudflare Access / OIDC** — Envoyez d’abord l’URL de l’application. Après connexion, choisissez **Demander l’accès**. Dans **Administration → Utilisateurs**, vérifiez l’identité, choisissez le rôle et acceptez ou refusez. Seul le propriétaire peut choisir un compte existant par nom ou e-mail. L’association donne tous les droits du compte. Reconnectez-vous après approbation. La demande expire après 14 jours. Après un refus, attendez 7 jours. Si les demandes sont désactivées, choisissez lors de la création du compte **Ajouter avec un identifiant**.
- **Web et Remote MCP.** Créez l’utilisateur dans **Utilisateurs**, enregistrez son identité pour la méthode de connexion choisie et transmettez-lui l’URL de l’application web.
- **CLI, Local MCP et API HTTP.** Créez un compte de service associé à l’utilisateur. Dans **Clés d’API → Émettre une clé d’API**, émettez une clé de rendu avec `render:create` et `render:read:own` (préfixe `lrk_...`) et transmettez-la par un canal sûr. Les clés API sont inutilisables tant que le compte est désactivé. Après réactivation, les clés non expirées et non révoquées fonctionnent si le propriétaire est actif.

### Remplacer une clé API dont le secret n’a jamais été reçu {#発行済み-api-キーのシークレットを受け取れなかった場合}

Si la clé a été émise mais que le secret, affiché une seule fois, n’est jamais parvenu à son destinataire, révoquez-la et créez-en une nouvelle pour le même compte de service avec les autorisations prévues.

Dans la CLI d’administration, recherchez l’ID de la clé émise, son compte de service et ses autorisations. L’exemple réémet une clé de rendu. Remplacez les ID, le nom et les autorisations par les vôtres.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

Dans `/admin/`, ouvrez **Clés API** et repérez la clé par son nom et son préfixe. Sous **Détails**, vérifiez l’ID de la clé, le compte de service et les autorisations. Cliquez sur **Révoquer** dans cette ligne et confirmez. Choisissez ensuite **Émettre une clé API**, le compte de service, le type de clé et les autorisations prévues, saisissez un nom et cliquez sur **Émettre**. Cliquez sur **Copier**, enregistrez la clé en lieu sûr, puis cliquez sur **Fermer**. La clé ne s’affiche qu’une fois. Transmettez-la par un canal sécurisé.

## Relier Renderer à la passerelle publique {#ai-relay}

L’administrateur doit activer une seule fois le relais HTTPS ou l’agent.

**HTTPS**

Dans la configuration du serveur, ouvrez **Relais HTTPS** pour vérifier l’adresse publique. `/mcp` et `/.well-known/oauth-protected-resource/mcp` doivent être accessibles en HTTPS sur le port 443.

Vous pouvez aussi vérifier l’état avec `sudo n624-latex server ai https status --json`. Affichez les modifications avec `sudo n624-latex server ai https enable` ou `sudo n624-latex server ai https disable`, puis répétez la commande avec `--approval ID` pour confirmer. Remote MCP redémarre normalement. Si le service est arrêté ou en panne, la configuration enregistre la désactivation sans le démarrer. Le relais restera désactivé au prochain démarrage. La désactivation conserve la clé partagée avec l’agent.

**Agent**

`server ai` accepte encore l’ancien nom `server chatgpt`. `--skip` permet de différer la configuration. Enregistrez l’agent avec `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, puis configurez et démarrez le service séparément. Vérifiez son état avec `sudo n624-latex server ai --status`.

`--stop` arrête et désactive le service. `--retire-key` révoque d’abord la clé, puis arrête et désactive le service. Pour renouveler la clé, ajoutez `--rotate-agent-key` à la commande d’enregistrement. Une fois la clé renouvelée, redémarrez le service de l’agent. Si vous l’enregistrez de nouveau après `--retire-key`, exécutez plutôt `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.

[Ajouter l’application](/fr/docs/ai-connections/#アプリを追加する)

### Pièces jointes de ChatGPT {#chatgpt-attachments}

Avec Remote MCP en direct ou le relais HTTPS, Renderer récupère les fichiers. Si `REMOTE_MCP_FILE_ORIGINS` est absent ou vide, l’import est désactivé. Pour un agent, consultez les [réglages de la passerelle](#public-mcp-gateway).

OpenAI ne précise pas les hôtes de distribution. S’ils changent, une liste fixe peut bloquer l’import (`ATTACHMENT_ORIGIN_INVALID`). Pour ChatGPT, utilisez de préférence `REMOTE_MCP_FILE_ORIGINS=*` dans `/etc/latex-renderer/renderer.env`.

> [!WARNING]
> Utilisez `*` seul. Une liste mixte empêche le démarrage. Un utilisateur connecté disposant de `mcp:render` peut alors demander au service de récupérer des URL HTTPS publiques sur le port 443 dans les limites de durée, de taille et de simultanéité.
>
> Les deux modes refusent les identifiants, fragments, redirections, adresses IP littérales, adresses non publiques et noms connus de Renderer et de la passerelle. Certains alias inconnus peuvent échapper au contrôle. Ne consignez ni URL signées ni noms d’hôtes.

Exécutez `sudo systemctl restart latex-renderer-remote-mcp.service`. Actualisez les outils dans ChatGPT, vérifiez `attachmentImport` dans `get_renderer_capabilities` et testez l’import d’un ZIP et l’examen d’un PDF. Pour désactiver l’import, videz `REMOTE_MCP_FILE_ORIGINS`, redémarrez et actualisez les outils.

Pour une liste précise uniquement, appelez `get_profile` avec un compte de test connecté directement à Remote MCP. Affectez son identifiant à `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, redémarrez et actualisez les outils. Joignez un exemple dans ChatGPT et appelez `verify_attachment_delivery_origin`. Cet outil renvoie uniquement l’origine HTTPS sans télécharger le fichier. La passerelle publique ne le propose pas.

Indiquez dans `REMOTE_MCP_FILE_ORIGINS` les origines HTTPS vérifiées (noms DNS, port 443) séparées par des virgules. Supprimez `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER`, redémarrez et actualisez les outils.

### Exploiter sa propre passerelle publique {#public-mcp-gateway}

Modifiez `/etc/latex-renderer-mcp-gateway/gateway.env`. Suspendez les nouveaux envois. Avant de redémarrer la passerelle, laissez les appels, les envois et les nouvelles tentatives de finalisation se terminer dans le même processus.

Avec un agent sortant, la passerelle récupère les fichiers. Si `GATEWAY_FILE_ORIGINS` est absent, seul `https://files.oaiusercontent.com` est autorisé. Une valeur vide désactive l’import. Indiquez les origines vérifiées séparées par des virgules ou utilisez `GATEWAY_FILE_ORIGINS=*` pour ChatGPT. Les mêmes [règles d’accès et exclusions](#chatgpt-attachments) s’appliquent. Après redémarrage, actualisez les outils et testez un ZIP et un PDF.

- [Limites des pièces jointes](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Relais par agent (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Les appels courants partagent `GATEWAY_MAX_OPERATIONS` (256 par processus) et `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (en général 32 par profil). `0` désactive la limite correspondante. Augmentez ou supprimez l’ancien réglage `GATEWAY_MAX_OPERATIONS=2` pour dépasser deux appels.
- `GATEWAY_QUEUE_WAIT_MS` autorise normalement 10000 ms d’attente. `0` impose un refus immédiat. `GATEWAY_MAX_QUEUED` (16 au total) et `GATEWAY_MAX_QUEUED_PER_PROFILE` (généralement 4 par profil) limitent la file. Si la file est pleine ou le délai écoulé, la passerelle renvoie `gateway_busy`. Cette limite s’applique aussi à l’attente avant le début du téléchargement.
- Les réponses dépassant `GATEWAY_ORDINARY_RESPONSE_BYTES` (160 KiB par défaut) comptent intégralement dans `GATEWAY_LARGE_BUDGET_BYTES` (48 MiB par défaut). `GATEWAY_MAX_RESPONSE_BYTES` limite chaque réponse (24 MiB dans cet exemple). À la limite globale ou par profil (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`), les nouveaux appels et les lectures HTTPS et sur le canal de fichiers de l’agent attendent. L’annulation reste possible. Si la réponse occupe une place ou de la mémoire, le délai d’envoi par défaut est de 60 secondes dès qu’elle est prête, quelle que soit sa taille (`GATEWAY_REPLY_DELIVERY_MS`). Consultez les [limites mémoire des services](#service-memory-limits) et le [tableau complet des réglages](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md).

`GATEWAY_NATIVE_UPLOADS=off` masque les envois natifs par défaut. `test` vise les profils indiqués et `on` tous les profils. Les deux exigent `mcp:render`. Avec toutes les autorisations, vous disposez de 74 outils par défaut et de 77 avec les envois. Les téléchargements et imports par URL sont indépendants.

Pour `test`, appelez `get_profile` via la passerelle avec chaque compte. Copiez `structuredContent.id` dans `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` (au moins un identifiant, sans doublons, séparés par des virgules sans espaces). Laissez la liste vide pour `off` et `on`.

## Mises à jour et retour arrière {#更新とロールバック}

### Mettre à jour l’application {#アプリケーションを更新する}

[Avant la mise à niveau](/fr/docs/updates/#update-preflight)

- En tant que propriétaire, ouvrez **Administration → Mises à jour**. Consultez [Mettre à jour le serveur ou revenir à la version précédente](/fr/docs/updates/).
- Pour changer la version ou les langues de TeX Live, ouvrez **Administration → Environnement TeX**. Consultez [Configurer l’environnement TeX](#tex環境の初期設定).

> [!DETAILS] 履歴資料　Migration et récupération particulières
>
> ### Migrer le programme de mise à jour root v1.2.x vers la séparation des privilèges {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> Consultez les [instructions de migration du programme de mise à jour](/fr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合).
>
> ### GNU tar interrompt l’extraction avec Function not implemented {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> Consultez la [procédure en cas d’erreur d’extraction](/fr/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合).
>
> ### Le verrou des modifications est utilisé {#mutation-lockが使用中と表示される場合}
>
> Consultez la procédure pour [identifier le processus détenant le verrou](/fr/docs/reference/#mutation-lockが使用中と表示される場合).

## Sauvegardes {#バックアップ}

Pour les sauvegardes périodiques, les points de récupération avant mise à jour, les tests de restauration et la récupération, consultez [Créer, vérifier et restaurer des sauvegardes](/fr/docs/backups/). Si la position d’exportation de l’audit diverge après restauration, consultez [Récupérer les journaux d’audit](/fr/docs/reference/#監査ログの復旧).

## Dépannage {#問題が起きた場合}

| Symptôme | Première vérification |
| --- | --- |
| Impossible d’accéder à `/app/` | DNS, certificat TLS, configuration du Tunnel ou du proxy et ordre de démarrage des services locaux |
| Seuls les administrateurs ne peuvent pas se connecter | Identité ou identifiant explicite du propriétaire, `AUTH_MODE`, émetteur, audience et rôles |
| Impossible de récupérer l’image TeX | Accès HTTPS à `ghcr.io`, visibilité du paquet et architecture de l’étiquette |
| Une modification de TeX prend du temps | Identifiant de l’opération et journaux expurgés d’Image Manager |
| Une mise à jour est refusée | Immutabilité de la version, empreinte de l’archive, parcours de mise à jour et espace libre |
| La préparation de l’hôte s’arrête sur un chemin non sûr | Vérifiez que `/var/lib/latex-renderer` appartient à `root:latex-renderer` et possède le mode `2770` |
| Seule la page des mises à jour échoue | Présence de `client-dist/manifest.json` dans la distribution et état d’Admin Web |
| La conversion ne démarre pas | État de la file, au moins 5 Gio libres, service du processus de traitement et socket de Docker sans privilèges root |
| Des problèmes apparaissent juste après une mise à jour | Suspendez l’admission de nouvelles tâches et examinez les versions antérieure et actuelle de l’application et de l’environnement avant de décider d’un retour arrière |

Notez l’identifiant de l’opération, l’étape en échec et un code d’erreur que vous pouvez partager. Consultez [Dépannage](/fr/docs/troubleshooting/), [Sécurité des comptes et des documents](/fr/docs/security/) et [Paramètres de déploiement et fichiers de configuration (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md).

## Limites de mémoire des services {#service-memory-limits}

Les services permanents démarrent avec des limites provisoires de mémoire et de tâches. Ces valeurs seront revues après des mesures sur des hôtes de production.

| Services | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 Gio | 1,5 Gio |
| `latex-renderer-public-mcp-gateway` | 1,5 Gio | 2 Gio |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 Mio | 1 Gio |

Chaque service définit aussi `TasksMax=256`, `MemorySwapMax=0` et `OOMPolicy=stop`. Si le noyau arrête un processus de l’unité pour libérer de la mémoire, systemd arrête puis redémarre le service.

Ces limites contiennent un service isolé qui s’emballe. Elles s’appliquent par unité, ne réservent pas de RAM et n’empêchent pas un manque de mémoire sur tout l’hôte. Les trois API, le MCP distant et le web totalisent un `MemoryMax` d’environ 7 Gio, ou 8 Gio avec la passerelle autonome. C’est déjà plus que la RAM des petits hôtes. La passerelle MCP publique et l’agent ajoutent 2 Gio et 1 Gio sur le même hôte. Sur un petit hôte, réduisez les limites afin de laisser assez de RAM au worker de rendu, à ses tâches et au système d’exploitation.

Node.js dimensionne son tas JavaScript d’après ces limites. En pratique, `MemoryHigh` plafonne le tas à un peu plus de la moitié de sa valeur : environ 432 Mio pour 768 Mio, 560 Mio pour 1 Gio et 864 Mio pour 1,5 Gio. Les versions précédentes se basaient sur la RAM de l’hôte.

Pour les modifier, exécutez `sudo systemctl edit UNIT` avec le nom de l’unité réellement active, ajoutez les nouvelles valeurs et redémarrez le service :

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Sur les hôtes installés avant le service web unifié, celui-ci s’appelle `latex-renderer-admin-web.service`. Placez-y le drop-in. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` indique lequel est chargé. Les drop-ins de `/etc/systemd/system/UNIT.d/` sont conservés lors des mises à jour de l’application.

Les limites de la passerelle MCP publique et de l’agent doivent couvrir leurs limites de requêtes configurées. Si vous augmentez `GATEWAY_MAX_*` dans `gateway.env` ou `RENDERER_RELAY_MAX_*` dans `agent-limits.env`, augmentez aussi `MemoryHigh` et `MemoryMax` du même service. Pour distinguer les types de panne, consultez [Limites de mémoire des services](/fr/docs/troubleshooting/#service-memory-limits) dans le dépannage.

## Stockage des sorties de rendu {#output-storage}

Le stockage des sorties contient des fichiers temporaires pendant une étape de rendu. Avant d’accepter les résultats, le worker vérifie aussi leur taille logique et le nombre de fichiers et de répertoires. Les documents et sorties enregistrés ont leurs propres limites.

| Mode | Prérequis de l’hôte et protection des sorties |
| --- | --- |
| `auto` — Automatique (recommandé) | Essaie d’abord **Volume ext4**, puis **Quota de projet**. Les deux limites du système de fichiers doivent être vérifiées. Si aucun ne fonctionne, **Surveillance** est utilisé afin que le rendu continue sur les hôtes sans périphérique loop ni quota de projet utilisables, comme certains invités LXC. |
| `ext4-volume` — Volume ext4 | **Complète** après vérification par le worker. Nécessite des périphériques loop utilisables, de l’espace disque et les outils `e2fsprogs` et `quota`. Le service de l’hôte prépare un volume ext4 dédié avec des limites d’octets et d’inodes. |
| `project-quota` — Quota de projet | **Complète** une fois que le worker a vérifié des limites strictes d’octets et d’inodes appliquées sur le système de fichiers ext4 ou XFS existant. La configuration les attribue à un répertoire dédié. Avec un quota souple ou illisible pour le worker, la limite concernée reste non vérifiée. XFS peut utiliser `prjquota`. ext4 nécessite les fonctionnalités `project` et `quota` et des quotas de projet activés. |
| `zfs-quota` — Quota ZFS | Au mieux **Partielle**. Nécessite les outils OpenZFS et la prise en charge des ACL POSIX. Une valeur `quota` ou `refquota` vérifiée du dataset peut fournir une limite d’octets partagée. Les limites d’octets et d’objets des projets ZFS sont indiquées séparément, car elles sont appliquées de façon asynchrone. |
| `btrfs-quota` — Quota Btrfs | Au mieux **Partielle**. Nécessite `btrfs-progs`, un sous-volume dédié et des informations de quota lisibles par le worker. Un qgroup ou un quota simple vérifié peut fournir une limite d’octets partagée. Btrfs ne fournit pas ici de limite du nombre de fichiers. Le calcul des quotas peut coûter en performances, surtout avec des extents partagés et des instantanés. |
| `external-storage` — Stockage externe | **Partielle** ou **Surveillance seule**, selon ce que le worker peut vérifier. Utilisez un point de montage ou un répertoire préparé, par exemple un point de montage Proxmox LXC, une partition dédiée, un volume LVM, un dataset, un sous-volume ou un répertoire avec quota. Les limites s’appliquent à l’espace partagé. |
| `tmpfs` — tmpfs (déconseillé) | **Complète** une fois le montage vérifié par le worker. TeX et ses sorties partagent la RAM de l’hôte, qui peut être épuisée par de grands documents. La configuration ajoute l’allocation de sortie à la limite de mémoire de TeX et au seuil de mémoire libre, et prévient si la limite de mémoire de l’hôte ne couvre pas les deux. |
| `monitoring` — Surveillance | **Surveillance seule**. Le worker contrôle les sorties pendant le rendu et arrête les étapes qui dépassent une limite. L’utilisation peut la dépasser entre deux contrôles. |

**Complète** signifie que le système de fichiers applique à l’espace de travail une limite d’octets et une limite d’inodes pour les fichiers et répertoires. **Partielle** signifie qu’au moins une limite applicable est vérifiée sur un stockage partagé. **Surveillance seule** signifie qu’aucune de ces limites n’est vérifiée pour le volume de sortie configuré. Le mode automatique privilégie un volume propre à l’application, car il peut y définir les deux limites sans modifier le système de fichiers existant. Avec un quota de projet, il peut réutiliser un système de fichiers où ces quotas sont déjà activés. Les modes ZFS, Btrfs et externe utilisent un espace partagé et doivent être choisis explicitement. Choisissez aussi `tmpfs` explicitement pour les rendus complets. Avec un worker sur disque, une étape dont l’allocation est plus petite peut utiliser un tmpfs privé avec sa propre limite d’octets et une mémoire comptabilisée.

Si un mode choisi explicitement devient indisponible, l’état en affiche la cause et le worker attend son rétablissement avant de lancer de nouveaux rendus. Changez de mode dans la configuration du serveur.

Pour ZFS, Btrfs et le stockage externe, préparez dans `/var/lib/latex-renderer/output-storage` un chemin séparé appartenant à root, sans droit d’écriture pour le groupe ni les autres. Le worker et l’UID correspondant du conteneur Docker rootless doivent pouvoir traverser les répertoires parents. La configuration y gère son propre espace de travail et ses droits. Elle ne modifie ni partitions, ni systèmes de fichiers, ni montages, ni quotas de l’hôte. Docker reste en mode rootless, même si l’hôte est un invité LXC.

Dans l’administration web, ouvrez **Système → État** et vérifiez **Mode de sortie configuré**, **Mode de sortie effectif**, **Système de fichiers de sortie**, les deux limites, **Protection de la sortie** et **Dernière vérification de la sortie**, ainsi que **Motif du repli ou de l’échec** le cas échéant. Les mêmes données figurent dans `rendering.output` de `n624-latex admin system status --json`. Sur l’hôte, `sudo n624-latex server config status` les affiche sous `output` et `sudo /usr/bin/n624-latex server setup --plan` inclut l’état des sorties et les avertissements.

Pour changer de mode, ouvrez `sudo /usr/bin/n624-latex server setup --web` ou `--cui` et choisissez **Capacité et délais → Mode de stockage de sortie**. Vérifiez et appliquez la modification, puis contrôlez le mode effectif et les limites dans l’administration. Pour l’automatisation, prévisualisez `--set runtime.outputMode=MODE` avec `server config preview`, puis transmettez la même modification et l’identifiant renvoyé dans `--approval` à `server config apply`.

## Modifier l’environnement TeX {#tex環境の初期設定}

La configuration initiale prépare l’environnement de compilation. Pour ajouter des langues ou changer la version de TeX Live, ouvrez **Administration → Environnement TeX** (`/admin/tex-environment/`). L’exemple suivant prend en charge l’anglais et le japonais.

| Réglage | Valeur recommandée |
| --- | --- |
| Mode de sélection | `latest` (pour une étiquette à date fixe, choisissez-en une qui correspond à votre architecture) |
| Langue | `collection-langenglish`, `collection-langjapanese` |
| Mises à jour automatiques ordinaires | `weekly` |

Choisissez **Mode de sélection → Date** et saisissez `2026-12-03-r2` (`-r2`–`-r99`) dans **Version**. Les mises à jour ordinaires passeront en mode manuel. Seule une date sans suffixe permet de construire localement une image manquante. Cette option est activée par défaut. Avec `operator.managerBuilder=true`, une image de base publiée est nécessaire.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- Vérifiez `current.debianSnapshot` dans la sortie de `n624-latex admin tex status`.
- Trouvez l’identifiant avec `n624-latex admin tex history` et consultez les détails avec `n624-latex admin tex operation <id>`.

Choisissez `daily`, `weekly`, `monthly` ou `manual` pour les mises à jour ordinaires. Les étiquettes hebdomadaires et mensuelles restent fixes. Activer séparément les mises à jour de sécurité autorise les correctifs signés même en mode manuel ou avec une image épinglée. Consultez la gravité et les correctifs proposés avec `n624-latex admin tex status` et l’historique avec `n624-latex admin tex history`.

- Seule l’**image de base** sans langues est téléchargée depuis le paquet public sur GHCR et épinglée par son empreinte. Le serveur construit une **image d’exécution** avec les langues sélectionnées et le code actuel du moteur de rendu. Une image locale de même configuration est réutilisée. Les images d’exécution ne sont pas publiées à l’extérieur.
- La construction continue même si vous fermez le navigateur. Vérifiez ensuite l’environnement actif et les langues dans l’administration. Si le téléchargement échoue, vérifiez l’accès HTTPS à `ghcr.io` et la compatibilité de l’architecture.

### Nettoyage automatique du disque {#自動容量整理}

> [!DETAILS] Nettoyage des images inutilisées et du cache de construction
>
> Par défaut, Image Manager nettoie les images gérées inutilisées toutes les 24 heures. Il protège la base et l’environnement actifs, ceux conservés pour le retour arrière, ainsi que les images référencées dans la configuration. Les autres peuvent être supprimées 24 heures après leur création. Le nettoyage vise 2 Gio de cache de construction inutilisé, sans imposer de limite à Docker dans son ensemble.
>
> Ajustez les valeurs dans `/etc/latex-renderer/renderer.env` et appliquez-les avec `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` en l’absence de mise à jour TeX en cours.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Conserver les anciennes images de rendu pour les aperçus. Désactivez cette option pour gagner de la place. Si l’image d’origine manque, les nouveaux aperçus utilisent l’image actuelle et peuvent avoir un aspect différent.
> - `INTERVAL_HOURS` accepte `0` pour désactiver le nettoyage ou un intervalle de `1` à `720` heures. À partir de 5 minutes après le démarrage, l’échéance de nettoyage est vérifiée toutes les 5 minutes. Un verrou commun diffère le nettoyage pendant les mises à jour et déploiements. Le nettoyage manuel via le web ou la CLI retire les éléments non protégés sans attendre la fin de la conservation.
> - `RETENTION_HOURS` accepte de `0` à `8760` heures et `BUILD_CACHE_MAX_GIB` de `0` à `1024` Gio.
> - Depuis `1.3.4-rc.2`, les métadonnées Buildx de Docker sans privilèges root sont isolées dans `.docker/buildx-worker` dans le dossier personnel du processus de traitement pour éviter les problèmes de permissions avec les constructions de root. Le nettoyage automatique ignore les images des anciennes configurations et les dossiers de récupération manuelle. Supprimez les éléments individuellement après avoir vérifié qu’ils sont inutiles. Ne supprimez jamais directement le répertoire de données de Docker.

## Privilèges d’installation et d’exploitation {#sudoと通常運用の境界}

L’installation initiale prépare les utilisateurs système, les répertoires, les unités `systemd`, Docker sans privilèges root et les fichiers de clés avec `sudo`. **En exploitation normale, le web et l’API d’administration ne reçoivent pas de privilèges `sudo`.**

- **Modifications de TeX.** Elles sont demandées à Image Manager, qui appartient à root, via un socket Unix aux permissions restreintes.
- **Mises à jour.** Un socket Unix donne accès au contrôleur Update Manager non root, qui délègue des opérations fixes à un auxiliaire root de courte durée.
- **Exclusion mutuelle.** Un verrou partagé sérialise les modifications de TeX et les mises à jour. Le web et l’API ne permettent pas de transmettre à root des commandes, chemins ou URL arbitraires.

## Configuration et secrets {#設定と秘密情報}

Les paramètres propres à l’hôte et les secrets sont stockés hors de l’application et de l’arbre de travail Git, par exemple dans `/etc/latex-renderer/`.

| Chemin | Contenu | Mode recommandé |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Profil d’accès, URL, limites et configuration non secrète de l’IdP | `0640` |
| `/etc/latex-renderer/deployment.env` | Identifiants et jetons propres au profil Cloudflare | `0600` |
| `/etc/latex-renderer/update-manager.env` | Compte de déploiement non root | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Liaisons et routes du Worker de production | `0600` |
| `/etc/cloudflared/config.yml` | Règles d’entrée du Cloudflare Tunnel | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper et identifiants des gestionnaires | Selon le fichier |
| `/etc/latex-renderer/ticket-keys/` | Clés de signature des tickets (`TICKET_SIGNING_KEY_DIR`) | Dossier `0750`, fichiers de clé `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | Secret du client pour le profil OIDC | `0440` |

> [!WARNING]
> Ne versez pas dans Git et ne collez pas dans des tickets ou demandes d’assistance les fichiers `.env`, jetons Cloudflare, identifiants du Tunnel, clés d’API, bases SQLite, documents, PDF ou journaux réels non expurgés. Les `*.example` du dépôt servent de modèles pour consulter les champs.

## Installation manuelle depuis une archive tar et anciennes versions {#手動配置-旧版向けの構築手順-tarball-導入}

Avec APT et `sudo /usr/bin/n624-latex server setup`, l’assistant réalise ou guide l’extraction, la préparation de l’hôte et l’inscription du propriétaire. Dépliez la section suivante si vous déployez manuellement `v1.12.2` ou devez examiner les limites d’accès ou le changement d’authentification.

> [!DETAILS] Télécharger, vérifier, déployer et inscrire le propriétaire avec la v1.12.2
>
> Pour une nouvelle installation manuelle, utilisez la version stable [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2), archive `latex-renderer-server-1.12.2-managed.tar.gz`. Son étiquette et ses fichiers sont immuables après publication. Le déploiement direct depuis la branche de développement `main` et le `docker build` local de TeX ne sont pas pris en charge en exploitation.
>
> ### Télécharger et vérifier la v1.12.2 {#v1-6-9をダウンロードして検証}
>
> Adaptez `asset=` à `version=`. À partir de la version v1.8, utilisez `latex-renderer-server-$version-managed.tar.gz`. Pour les versions antérieures, omettez `-managed`.
>
> Préparez `curl`, `jq`, `tar`, `sha256sum` et une CLI GitHub compatible avec `gh attestation verify`. Node.js et Corepack sont installés plus loin pendant la préparation de l’hôte.
>
> Avec un compte ordinaire, exécutez les étapes suivantes dans la même session Bash. Le SHA-256 de GitHub Releases et la signature de provenance de GitHub Actions sont vérifiés. Les données de provenance sont transmises de l’API publique à `gh` sans compte ni jeton GitHub. En cas d’échec d’une étape, `bundle_root` reste indéfini. Corrigez la cause et réessayez.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Préparer l’hôte {#ホストを準備}
>
> Installez `setfacl` pour les permissions du stockage, `bsdtar` pour l’extraction dans le programme de mise à jour restreint et `unzip` pour contrôler les ZIP. Suivez les instructions officielles pour installer Node.js 26 ou 24 (`/usr/local/bin/node` et `/usr/local/bin/corepack`) et les outils Docker sans privilèges root. Pour `cloudflare`, installez également `cloudflared`. Update Manager installe et vérifie avec Corepack le pnpm indiqué pour l’utilisateur de déploiement.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Depuis le compte habituel de déploiement, initialisez l’hôte et configurez Docker sans privilèges root pour `latex-render-worker`.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Créer la configuration propre à l’hôte {#ホスト固有設定を作成}
>
> Pour une nouvelle installation manuelle, définissez `RENDERER_OUTPUT_MODE` dans `renderer.env`. La valeur par défaut est `auto`. Les prérequis des modes et la modification d’une installation gérée sont décrits dans [Stockage des sorties de rendu](/fr/docs/self-hosting/#output-storage).
>
> Créez `renderer.env` pour tous les profils et configurez `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` et `AUTH_MODE`. Il n’existe pas d’alias tel que `ADMIN_ALLOWED_ORIGINS`. L’origine autorisée pour les opérations du navigateur doit correspondre exactement à `PUBLIC_ORIGIN`.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **Profil `cloudflare`.** Remplacez `example.com`, `REPLACE_*`, tous les UUID et l’audience Access par les valeurs de votre installation. Pour un Tunnel géré à distance, omettez le `config.yml` local et vérifiez au préalable que le connecteur est actif.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **Profil `standalone`.** Installez Nginx, Caddy ou Apache, copiez un exemple de `deploy/reverse-proxy/` et indiquez le FQDN et les chemins des certificats. Le proxy retire les en-têtes `CF-Access-*` entrants et remplace l’adresse IP du client. N’exposez pas directement les services locaux sur les ports 3100 à 3105.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **Avec `AUTH_MODE=oidc`.** Inscrivez `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` auprès de l’IdP. Dans `renderer.env`, configurez `OIDC_ISSUER` et `OIDC_CLIENT_ID` et enregistrez le secret dans un fichier distinct sans saut de ligne final. La session dure jusqu’à l’expiration du jeton d’identité de l’IdP, dans la limite de 8 heures. Si c’est trop court, prolongez la durée de vie du jeton d’identité dans l’IdP.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Déployer les services {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - L’amorçage télécharge à nouveau et vérifie l’archive publiée immuable, sépare l’arbre de contrôle de root de l’arbre de construction sans privilèges, construit `client-dist` et le déploie dans `/opt/latex-renderer/releases/$release_id`. Il refuse les machines ayant déjà une base de données ou un `current`. Après installation, utilisez la procédure normale de mise à jour.
> - Avant le déploiement, vérifiez `renderer.env` (propriétaire root, mode `0640`, sans clés en double), `PUBLIC_ORIGIN`, les paramètres d’authentification ainsi que le propriétaire, les permissions et la longueur du pepper et des secrets, sans afficher leurs valeurs.
> - Le programme de mise à jour est conservé séparément dans `/opt/latex-renderer/updater`, comme décrit par `docs/independent-updater.md` dans le dépôt. Seul le groupe principal du compte de déploiement peut traverser `/opt/latex-renderer/update-staging`. Chaque étape est isolée avec `0700` et nettoyée à la fin ou, si elle est interrompue, lors d’un démarrage ultérieur après 24 heures.
>
> ### Périmètre d’accès public {#公開境界}
>
> - **`cloudflare-access`.** Protégez `/auth/*`, `/app/`, `/admin/` et `/oauth/authorize` avec la même application Access pour utilisateurs humains et vérifiez également l’audience à l’origine. Avec Cloudflare et OIDC ou mot de passe, veillez à ce qu’Access ne bloque pas `/auth/*`. La documentation et les téléchargements sont publics. Les Worker Routes desservent uniquement la partie publique de l’API de rendu. Dans les règles d’entrée du Tunnel, placez d’abord les chemins précis de l’API et de l’administration, puis le web par défaut, et enfin `http_status:404`.
> - **`standalone`.** Un proxy inverse TLS répartit les requêtes par chemin entre les services locaux. Seules les petites opérations de tickets JSON sont relayées au Standalone Gateway sur le port 3105. L’exemple Nginx limite les connexions et la fréquence des connexions par mot de passe et des appels à l’API de tickets. Caddy et Apache sans extension n’offrent pas de limite équivalente par client. Il faut l’appliquer sur un répartiteur de charge ou chez le fournisseur. Gardez privés `/internal/*`, la base de données et les sockets de gestion.
>
> ### Premier propriétaire {#最初のowner}
>
> L’identité externe repose sur `provider + issuer + subject` et l’identité par mot de passe sur `login name`. L’adresse électronique sert uniquement à l’affichage. Les comptes ne sont ni associés par coïncidence d’adresse ni créés automatiquement lors de la connexion. Exécutez une seule fois la procédure correspondant à la méthode choisie.
>
> **Cloudflare Access ou OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Mot de passe local (exemple avec le nom `owner`)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### Modifier AUTH_MODE ultérieurement {#後からauth-modeを変更する場合}
>
> Suivez cette procédure si l’[assistant du serveur](/fr/docs/server-setup/) est indisponible.
> Créez une sauvegarde chiffrée et arrêtez l’API d’administration. À l’aide de l’identifiant immuable obtenu dans l’administration ou avec `users list` (format `user_...`), ajoutez la nouvelle méthode d’authentification. L’écrasement d’un identifiant existant est refusé et les sessions en cours sont révoquées. Modifiez ensuite `renderer.env` et redémarrez l’API et le web. Gardez les anciens identifiants jusqu’à la réussite de la connexion dans une fenêtre privée.
>
> Exécutez d’abord les préparatifs suivants puis uniquement les commandes de la méthode cible.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **Pour passer à OIDC ou Cloudflare Access**, saisissez `oidc` ou `cloudflare-access`.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Pour passer au mot de passe**, saisissez-le dans le champ masqué.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
