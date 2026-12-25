---
slug: ai-connections
category: IA et MCP
title: Connexions aux services d’IA
description: Relier ChatGPT ou Claude à votre propre serveur Renderer et gérer les accès.
navOrder: 46
updated: "2026-12-25"
since: "v1.9.0"
revision: "3d5425a2d1f5"
translatedFrom: "893d60f9aa8c"
---

La passerelle hébergée transmet les demandes. Pour traiter les documents, il vous faut un compte sur une instance auto-hébergée de LaTeX Renderer où les connexions aux services d’IA sont activées. Votre instance de Renderer conserve les documents, les tâches et les résultats.

## Ajouter l’application {#アプリを追加する}

- **ChatGPT** · Dans les paramètres des applications sur le Web, activez au besoin le mode développeur et créez une application personnalisée.
- **Claude** · Ajoutez un connecteur personnalisé dans les paramètres des connecteurs.

L’intégration ne figure encore dans aucun des deux répertoires. Vérifiez au besoin votre abonnement et les paramètres de votre espace. Indiquez `https://latex-mcp.n624.jp/mcp` comme serveur MCP et lancez la connexion avec OAuth.

Vérifiez le domaine indiqué sous **Après approbation, retour vers** et, le cas échéant, **Demandé par**. Ne vous fiez pas au seul champ **Nom indiqué par l’application (non vérifié)**. Si la demande ou le renvoi vers une application locale vous surprend, choisissez **Annuler**.

## Choisir le mode de connexion {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Si votre administrateur a configuré le relais HTTPS public sur le port 443, saisissez l’URL de votre serveur se terminant par `/mcp` dans **URL HTTPS de Renderer**, par exemple `https://renderer.example.com/mcp`. Choisissez **Se connecter via HTTPS**, connectez-vous à Renderer et autorisez l’accès.

### Agent {#エージェント}

Vérifiez que vous pouvez ouvrir Renderer, par exemple via le réseau local ou un VPN.

1. Pour un serveur privé, l’administrateur doit enregistrer et démarrer un agent qui contacte la passerelle. Choisissez **Utiliser un code de connexion**.
2. Connectez-vous à Renderer et ouvrez **Connexions aux services d’IA** sur `/oauth/relay`. Saisissez les huit chiffres dans **Code de connexion** et choisissez **Continuer**. Par défaut, vous avez cinq minutes pour autoriser l’accès à compter de l’ouverture de la page de consentement. Le code expire à la fin de ce délai.
3. Vérifiez l’application et les droits. Choisissez **Autoriser l’accès** puis, dans le navigateur initial, **Vérifier l’approbation**.

### Autorisations {#権限}

Les droits par défaut sont **Lire les documents** et **Créer, modifier et effectuer le rendu des documents**. Cochez **Autoriser l’annulation des tâches de rendu** si cette option est proposée et nécessaire. **Supprimer le contenu enregistré** nécessite une autorisation distincte après celle de lecture ou de rendu.

Sur la passerelle, vérifiez **Installation**, **Compte** et **Autorisations**. Choisissez **Confirmer la connexion**.

## Pièces jointes et téléchargements {#添付とダウンロード}

Si l’import depuis ChatGPT est activé, joignez une archive ZIP TeX, 2 à 100 fichiers séparés ou un PDF à examiner (20 MiB maximum). Le PDF et le rapport restent accessibles une heure après acceptation.

Par défaut, Renderer accepte 20 MiB par ZIP et 100 MiB au total après extraction de 500 fichiers au maximum.

En HTTPS, Renderer récupère les fichiers. Avec l’agent, la passerelle s’en charge.

Les transferts natifs dans Claude exigent une inscription au répertoire, un hôte approuvé et un compte éligible. Si le transfert est activé, Claude accepte par envoi un ZIP, 1 à 10 fichiers non vides ou un PDF à examiner, et propose jusqu’à dix téléchargements par réponse.

La configuration fournie en exemple prévoit 20 MiB au total par import via l’agent et 200 MiB par téléchargement. Les limites du client et du serveur s’appliquent aussi. Ouvrez les liens protégés (PDF, ZIP TeX) dans le navigateur utilisé pour l’autorisation. Gardez-les privés et demandez un nouveau lien après expiration (dix minutes par défaut). Pour les gros fichiers, passez par l’interface web de Renderer.

## Gérer les connexions {#接続を管理する}

Ouvrez [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) dans le navigateur utilisé pour l’autorisation. Après expiration (30 jours au maximum), relancez la connexion depuis l’application.

- **Déconnecter** · Coupe cet accès et conserve vos documents. Utilisez ensuite **Oublier la connexion** pour effacer l’entrée.
- **Changer de mode de connexion** · Validez l’autre méthode sur la même instance avec le même compte. Vous ne pouvez ni élargir les droits ni prolonger la durée.
- **Se reconnecter** · En HTTPS, si nécessaire, validez les mêmes droits avec le compte initial et choisissez **Confirmer l’identification**.

La passerelle conserve les données de connexion, les identifiants de compte, les autorisations et les justificatifs d’accès HTTPS chiffrés. La clé privée de l’agent reste sur votre serveur. La passerelle relaie sources, pièces jointes et résultats sans les conserver durablement. Consultez aussi la politique du service d’IA.

## Dépannage {#接続できないとき}

- **Impossible de vérifier la connexion à Renderer** · Vérifiez l’URL HTTPS publique, la version de Renderer et les paramètres du relais, puis réessayez.
- `agent_upgrade_required` / `renderer_upgrade_required` · Demandez à l’administrateur de mettre à jour l’agent et Renderer.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` · Demandez à l’administrateur de vérifier les paramètres d’import. Si un lien expire, vérifiez que les fichiers n’ont pas déjà été importés avant de les joindre à nouveau.
- Pour `invalid_client`, vérifiez l’adresse et enregistrez à nouveau l’application.
- Si le code est invalide, recommencez. Si **Hors ligne** s’affiche, faites vérifier l’agent.
- Pour **En maintenance** ou `429`, patientez. Après une interruption, vérifiez la tâche avant de la renvoyer.

## Administration du serveur {#管理者向けの操作}

`server ai` accepte encore l’ancien nom `server chatgpt`. `--skip` permet de différer la configuration. Enregistrez l’agent avec `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`, puis configurez et démarrez le service séparément. Vérifiez son état avec `sudo n624-latex server ai --status`.

`--stop` arrête et désactive le service. `--retire-key` révoque d’abord la clé, puis arrête et désactive le service. Pour remplacer la clé, ajoutez `--rotate-agent-key` à la commande d’enregistrement. Une fois la clé remplacée, redémarrez le service de l’agent. Si vous l’enregistrez de nouveau après `--retire-key`, exécutez plutôt `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
