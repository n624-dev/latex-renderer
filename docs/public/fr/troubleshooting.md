---
slug: troubleshooting
category: Dépannage et sécurité
title: Dépannage
description: Diagnostiquez les problèmes de connexion, d’installation, de conversion et de téléchargement.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "e9e443989329"
translatedFrom: "ff0af188ed88"
---

## Premières vérifications {#確認する順序}

1. **Consultez l’[état du service](/status/)** pour vérifier s’il existe un incident général ou une maintenance.
2. **Vérifiez la tâche existante.** Si la conversion est déjà lancée, ouvrez la même tâche dans l’**historique** ou exécutez `n624-latex jobs get <jobId>` avec la CLI.
3. **Lisez les diagnostics et le journal.** Sur le web, ouvrez les diagnostics de la page de résultats. Avec la CLI, consultez `.render/errors.json` et le journal détaillé `.render/compile.log`. En cas d’erreur dans un fichier généré, corrigez le fichier source indiqué dans le diagnostic.

Dans le menu d’administration, ouvrez [Notifications](/admin/notifications/) pour voir les problèmes en cours et l’historique. Le nombre indique les notifications en cours non lues. Suivez le lien de chaque notification pour examiner le problème. Le marquage comme lu pour tous ne clôt pas le problème.

Seuls les propriétaires voient les avis sur les polices. Les incidents temporaires des dernières 24 heures sont distincts des dommages confirmés. Les alertes de licence et de sécurité exigent un examen. Les dommages et changements de compatibilité exigent un nouveau contrôle réussi. Un échec automatique exige un nouvel essai réussi ou une intervention explicite.

Les administrateurs peuvent lancer `n624-latex admin notifications list` ou choisir `notifications` dans le menu `n624-latex admin`. Ajoutez `--all` pour voir l’historique. `n624-latex admin notifications get ID` affiche les détails. `n624-latex admin notifications seen ID --yes` marque la notification comme lue pour tous. Elle se ferme une fois le problème résolu. Seuls les propriétaires voient les alertes de sauvegarde.

[Envoi des notifications](/fr/docs/server-setup/#notification-delivery) — Le serveur signale l’ouverture et la résolution des incidents et fait jusqu’à cinq tentatives. Les propriétaires peuvent vérifier les échecs et la file d’attente, corriger les paramètres et envoyer un test.

## Problèmes fréquents {#代表的な問題}

### Installation et connexion {#インストール-ログイン}

- **La commande `n624-latex` est introuvable.**
  Ouvrez un nouveau terminal ou une nouvelle fenêtre PowerShell. Si le problème persiste, vérifiez le [PATH sous Linux ou macOS](/fr/docs/client/#linux-macos) ou consultez les [instructions d’installation sous Windows](/fr/docs/windows/#インストール).
- **La connexion à l’application web échoue.**
  Utilisez le compte enregistré et la méthode indiquée par l’administrateur (mot de passe, OIDC ou Cloudflare Access). Pour une connexion bloquée depuis ChatGPT ou Claude, consultez [Vérifier la connexion à Remote MCP](/fr/docs/mcp/#chatgptなどの接続を確認する).
- **La CLI renvoie `401` ou `403`.**
  Exécutez `n624-latex auth status` pour vérifier la clé enregistrée. Demandez à l’administrateur de confirmer qu’elle est active et possède les autorisations `render:create` et `render:read:own`. Si nécessaire, [enregistrez à nouveau la clé](/fr/docs/cli/#認証). Pour un serveur auto-hébergé, vérifiez également l’[URL du serveur (`LATEX_RENDER_BASE_URL`)](/fr/docs/cli/#接続先サーバー).

### Envoi et conversion {#アップロード-変換}

- **Le document principal est introuvable dans le ZIP.**
  Le point d’entrée par défaut est `main.tex` à la racine. Vérifiez si vous avez inclus le dossier parent ou indiquez le chemin relatif du document. Consultez [Préparer le ZIP](/fr/docs/projects/#構成).
- **La taille ou l’extension d’un fichier est refusée.**
  Retirez les fichiers générés inutiles ou non admis, ou configurez `.latexrenderignore`. Consultez les [fichiers acceptés et les limites](/fr/docs/projects/#制限).
- **La conversion reste en file d’attente ou la connexion est interrompue.**
  Le serveur peut poursuivre le traitement. Rouvrez la même page de résultats ou consultez le même identifiant de tâche avant d’en créer une autre.
- **Il manque des paquets ou des polices, ou le délai est dépassé.**
  Recherchez les noms disponibles dans l’[environnement de rendu](/app/environment/). En cas de dépassement du délai, examinez les macros complexes, images volumineuses et schémas TikZ près de l’endroit où le journal s’est arrêté.

### Télécharger les fichiers {#成果物の取得}

- **Le PDF est présent mais les SVG manquent.**
  Si **Réussite partielle** apparaît, enregistrez d’abord le PDF et sélectionnez **Réessayer uniquement le SVG**. Consultez [Relancer l’extraction des SVG](/fr/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **L’aperçu PNG est toujours en préparation.**
  Patientez ou rouvrez la même page. Vous pouvez télécharger le PDF définitif sans attendre.
- **La destination est occupée ou `OUTPUT_BUSY` apparaît.**
  Fermez la visionneuse qui utilise le PDF de sortie ou attendez que le processus en train d’écrire dans ce dossier se termine, puis relancez le téléchargement.
- **Le résultat a expiré ou l’espace de stockage est insuffisant.**
  Pour un résultat expiré, reconvertissez la révision enregistrée ou vos fichiers locaux. Si votre quota est atteint, supprimez les tâches terminées devenues inutiles. Si le disque du serveur est plein, prévenez l’administrateur. Vous pouvez aussi [planifier puis supprimer les révisions enregistrées](/fr/docs/cli/#revision-cleanup) devenues inutiles.

## Stockage des sorties de rendu sur un serveur auto-hébergé {#output-storage}

Ouvrez **Système → État** dans l’administration web ou exécutez `n624-latex admin system status --json`. Comparez **Mode de sortie configuré** et **Mode de sortie effectif**, puis vérifiez **Protection de la sortie**, les deux limites et **Dernière vérification de la sortie**. Si la cause est connue, elle figure sous **Motif du repli ou de l’échec**. Les mêmes informations apparaissent dans le récapitulatif de la configuration, avec `sudo n624-latex server config status` et avec `sudo /usr/bin/n624-latex server setup --plan`.

- **Le mode automatique affiche Surveillance.** Le rendu peut continuer. Le worker arrête une tâche dès qu’il détecte un dépassement, mais l’utilisation peut dépasser la limite avant cette détection. Vérifiez si l’hôte dispose de périphériques loop utilisables ou d’un système de fichiers ext4 ou XFS avec des quotas de projet appliqués. Certains invités LXC n’offrent ni l’un ni l’autre. Conservez Docker en mode rootless et utilisez le mode que l’hôte peut vérifier.
- **Un mode choisi explicitement affiche Indisponible ou la dernière vérification a échoué.** Lisez la cause et les journaux des services de sortie et du worker. Pour un stockage préparé, vérifiez qu’il est monté et accessible en écriture, et que le worker et l’UID correspondant du conteneur atteignent l’espace de travail. Réparez ce mode ou choisissez-en un autre dans la configuration du serveur. Le worker ne quitte pas de lui-même un mode choisi explicitement.
- **ZFS, Btrfs ou le stockage externe affiche Partielle ou Surveillance seule.** Vérifiez les limites partagées indiquées et si elles sont appliquées au volume de sortie configuré. Une allocation trop grande, la comptabilité asynchrone des projets ZFS ou des quotas masqués par l’hôte du conteneur peuvent ne laisser que la surveillance pendant l’écriture.
- **tmpfs signale un manque de mémoire ou un grand document échoue.** La vérification préalable ajoute l’allocation de sortie tmpfs à la limite de mémoire de TeX et au seuil de démarrage, puis compare ces deux valeurs à la limite de mémoire de l’hôte. Avec **Automatique (recommandé)**, les sorties ne sont pas placées dans tmpfs.

Une fois les prérequis de l’hôte corrigés, exécutez ces commandes en tant que root. Le script arrête le socket d’activation avant le worker, puis démarre le worker ou son socket selon le mode configuré.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Vérifiez à nouveau le mode effectif et le résultat. Le changement de mode et les prérequis sont décrits dans [Stockage des sorties de rendu](/fr/docs/self-hosting/#output-storage).

## Un service redémarre à cause de sa limite de mémoire {#service-memory-limits}

Exécutez `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` et lisez le journal du service avec `journalctl -u UNIT`. La passerelle MCP publique utilise son propre espace de noms de journal. Ajoutez-y `--namespace=latex-renderer-mcp-gateway`.

- **`Result=oom-kill`.** Le noyau a arrêté un processus de l’unité. Un manque de mémoire sur tout l’hôte peut le provoquer même si l’unité est sous `MemoryMax`.
- **Le journal contient `Reached heap limit` ou `JavaScript heap out of memory`.** Node.js a épuisé le tas JavaScript, plafonné par `MemoryHigh`. Le processus s’arrête de lui-même, donc `Result` affiche `core-dump` ou `signal` au lieu de `oom-kill`.
- **Le service ralentit sans redémarrer.** Sa mémoire reste au-dessus de `MemoryHigh` et le noyau en récupère une partie.

Après un arrêt par manque de mémoire, comparez l’évolution de `/sys/fs/cgroup/system.slice/<unit>/memory.events` au journal du noyau (`journalctl -k`) au moment du redémarrage. Le compteur `oom_kill` compte les victimes des deux types de manque de mémoire. Une hausse de `max` indique une pression sur la limite stricte de l’unité. Les compteurs peuvent être remis à zéro lorsque le cgroup est recréé.

- Si le journal indique `Memory cgroup out of memory`, vérifiez que le cgroup limité est bien l’unité. N’augmentez `MemoryHigh` et `MemoryMax` avec un drop-in que si elle a dépassé sa propre limite et que l’hôte a de la RAM disponible.
- S’il indique un `Out of memory` global, réduisez la charge ou ajoutez de la RAM. Augmenter la limite de l’unité n’aidera pas.

Pour la passerelle MCP publique et l’agent, vérifiez aussi si `GATEWAY_MAX_*` ou `RENDERER_RELAY_MAX_*` a été augmenté. Voir [Limites de mémoire des services](/fr/docs/self-hosting/#service-memory-limits).

## Des tâches attendent des ressources du serveur {#resource-wait}

Une tâche qui attend des ressources du serveur reste en file d’attente et démarre automatiquement dès que les conditions sont remplies. L’attente seule ne la fait pas échouer. Vous pouvez l’annuler si vous n’en avez plus besoin.

Si le Worker est en veille et qu’aucune tâche n’attend, il est normal que la dernière mesure soit ancienne. Les ressources seront mesurées à nouveau avant le prochain rendu.

Les administrateurs voient les conditions non remplies, les valeurs mesurées et requises ainsi que l’heure de la mesure sous **Condition de démarrage** sur la [page Système](/admin/system/), ou dans `rendering.admission` avec `n624-latex admin system status --json`. Pour examiner l’hôte, exécutez ces commandes.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **La RAM libre est faible.** Arrêtez les services inutiles ou ajoutez de la RAM. Si la RAM libre requise dépasse la RAM de l’hôte, aucune tâche ne peut démarrer. Un avertissement s’affiche alors : revoyez le réglage.
- **La pression est élevée.** Recherchez des sauvegardes, de grosses copies et l’utilisation du swap avec `vmstat 5`. Trouvez la cause avant de relever une limite.
- **Une mesure échoue.** Si PSI est illisible, les tâches attendent jusqu’à 30 secondes, puis démarrent sans cette vérification. La page affiche **Mesure indisponible**.

## Demander de l’aide {#問い合わせ}

- **Administrateur du serveur.** Indiquez l’heure du problème, l’opération interrompue, le code d’erreur et, si disponible, l’identifiant de tâche (`job_...`).
- **Signalez un bug ou proposez une amélioration** dans le [suivi public des problèmes](https://github.com/n624-dev/latex-renderer/issues). Décrivez ce que vous faisiez, les étapes et conditions pour reproduire le problème et le code d’erreur éventuel. Retirez toute information sensible.
- **Pour une aide confidentielle sur le plugin ChatGPT officiel**, écrivez à [contact@n624.jp](mailto:contact@n624.jp). Utilisez aussi cette adresse pour les questions de confidentialité ou les demandes de suppression des données de connexion. Dans le premier message, décrivez l’opération et indiquez le code d’erreur si vous l’avez.

N’incluez ni clés API, ni cookies, ni documents d’origine, ni PDF, ni journaux complets non modifiés dans un signalement public ou un premier e-mail.
