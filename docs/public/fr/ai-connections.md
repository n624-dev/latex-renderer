---
slug: ai-connections
category: IA et MCP
title: Connexions aux services d’IA (Votre propre serveur)
description: Relier ChatGPT ou Claude à votre propre serveur Renderer et gérer les accès.
navOrder: 46
updated: "2027-01-01"
since: "v1.9.0"
revision: "6a1dc772b2b5"
translatedFrom: "dfd0754ec736"
---

Ce guide vous explique comment accéder à votre serveur via la passerelle publique. [Connexions aux services d’IA (Ce site)](/fr/docs/mcp/)

La passerelle hébergée transmet les demandes. Pour traiter les documents, il vous faut un compte sur une instance auto-hébergée de LaTeX Renderer où les connexions aux services d’IA sont activées. Votre instance de Renderer conserve les documents, les tâches et les résultats.

## Ajouter l’application {#アプリを追加する}

L’administrateur doit activer une seule fois le relais HTTPS ou l’agent.

### Ajouter depuis le répertoire de Claude {#claude-のディレクトリから追加する}

1. Ouvrez [LaTeX Renderer dans le répertoire de Claude](https://claude.ai/plugins/id/fe9a51f9-03b9-4f45-9c0b-87eeb570f3f4%40anthropic-plugin-directory?via=directory) et ajoutez-le. Un skill qui explique à Claude comment l’utiliser est inclus.
2. Connectez le connecteur inclus. Lorsque la page de la passerelle s’ouvre, passez à la section [Choisir le mode de connexion](#renderer-への接続方式を選ぶ).

### Enregistrer manuellement {#手動で登録する}

Pour ChatGPT, ou si vous ne pouvez pas utiliser le répertoire de Claude, enregistrez l’URL de la passerelle publique. Pour HTTPS, saisissez ensuite l’adresse de votre serveur sur la page de la passerelle.

| Champ | ChatGPT | Claude |
| --- | --- | --- |
| Première étape | Dans les paramètres des applications sur le Web, activez le mode développeur et créez une application. | Dans la section des extensions, ouvrez le menu d’ajout et choisissez un connecteur personnalisé. |
| Nom | Un nom que vous n’avez pas encore utilisé | Nom de votre choix |
| URL du serveur MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Authentification | OAuth | OAuth (détection automatique) |
| Identifiant et secret du client | Laissez les deux champs vides | — |
| Client OAuth | — | `Claude's OAuth client (CIMD)` |
| En-têtes supplémentaires | — | Aucun |

L’intégration ne figure pas encore dans le répertoire de ChatGPT. Vérifiez au besoin votre abonnement et les paramètres de votre espace.

## Choisir le mode de connexion {#renderer-への接続方式を選ぶ}

Vérifiez qui demande l’accès et vers quel site le navigateur reviendra. Si le domaine est le même, il ne s’affiche qu’une fois. Ne vous fiez pas au seul champ **Nom indiqué par l’application (non vérifié)**. Si la demande ou le renvoi vers une application locale vous surprend, choisissez **Annuler**.

### HTTPS {#https}

Si l’administrateur a activé le relais HTTPS public sur le port 443, saisissez un nom comme `latex.example.com` dans **Adresse de votre LaTeX Renderer** ou collez l’adresse de la page ouverte dans votre navigateur. Choisissez **Continuer**, connectez-vous à Renderer. Avant d’autoriser l’accès, vérifiez le compte en haut à droite.

### Agent {#エージェント}

Vérifiez que vous pouvez ouvrir Renderer, par exemple via le réseau local ou un VPN.

1. Pour un serveur privé, l’administrateur doit enregistrer et démarrer un agent qui contacte la passerelle. Choisissez **Obtenir un code de connexion**.
2. Connectez-vous à Renderer et ouvrez **Connexions aux services d’IA** dans le menu de votre compte. Si cette option manque, ajoutez `/oauth/relay` à la fin de l’adresse du serveur et ouvrez cette adresse. Saisissez les huit chiffres dans **Code de connexion** et choisissez **Continuer**. Par défaut, vous avez cinq minutes pour autoriser l’accès à compter de l’ouverture de la page de consentement. Le code expire à la fin de ce délai.
3. Vérifiez l’application et les droits. Choisissez **Autoriser l’accès** puis, dans le navigateur initial, **Vérifier l’approbation**.

### Autorisations {#権限}

Les droits par défaut sont `mcp:read` et `mcp:render`.

- **Voir les documents et les résultats** (`mcp:read`) — L’application peut aussi consulter les journaux et les paramètres et télécharger des fichiers.
- **Créer, modifier et convertir des documents** (`mcp:render`) — L’application peut aussi ajouter ou retirer des fichiers dans un document.
- **Autoriser l’arrêt des conversions** (`mcp:cancel`) — Elle peut arrêter les conversions en attente ou en cours.
- **Autoriser la suppression de projets et de résultats de conversion** (`mcp:delete`) — Elle peut aussi supprimer des révisions, modifier la durée de conservation des résultats et choisir la version finale.
- **Autoriser le téléchargement et l’enregistrement de polices personnelles** (`mcp:fonts:prepare`) — L’application peut uniquement télécharger et enregistrer vos propres polices personnelles. Si vous ne cochez pas cette case, les outils associés ne figureront pas dans la liste. Case décochée par défaut. Cette version mémorise seulement votre choix. Elle ne télécharge et n’enregistre aucune police. [Changements d’autorisations depuis v1.12.2 Stable](/fr/docs/updates/#permission-changes)

Dans Renderer, autorisez séparément l’annulation des tâches et la suppression des projets enregistrés et des rendus. Les deux options sont désactivées par défaut. La suppression exige un droit de lecture ou de rendu que vous pouvez accorder en même temps. Reconnectez-vous pour ajouter des droits. Seuls les outils autorisés figurent dans la liste. Si elle est ancienne, actualisez-la dans l’application.

Avec les anciennes versions de Renderer en HTTPS, la passerelle affiche la case d’annulation décochée uniquement si l’application le demande. La suppression nécessite une demande explicite et un droit de lecture ou de rendu déjà accordé.

Si vous devez choisir une autorisation, revenez en arrière et sélectionnez-en une. Avec un code et un ancien agent, Renderer affiche une case d’annulation décochée uniquement si l’application en fait la demande. Vous ne pouvez pas autoriser la suppression de cette façon.

Sur la passerelle, vérifiez **Serveur**, **Compte** et **Autorisations**. Si l’adresse ou le nom du compte manque, dépliez la rubrique pour voir son identifiant. Si tout correspond, choisissez **Autoriser la connexion**.

**Premier message pour vérifier la connexion**

> Puis-je utiliser LuaLaTeX et TikZ sur ce serveur ? Merci de vérifier avant de lancer la moindre compilation.

## Pièces jointes et téléchargements {#添付とダウンロード}

**ChatGPT** nécessite l’import par URL de fichier. En HTTPS, Renderer récupère les fichiers. Avec l’agent, la passerelle s’en charge.

Joignez une archive ZIP TeX, 2 à 100 fichiers séparés ou un PDF à examiner (20 MiB maximum). Le PDF et le rapport restent accessibles une heure après acceptation.

[Récupérer le résultat d’un import de pièce jointe](/fr/docs/mcp/#添付の取り込み結果を確認する) / [Examiner un PDF joint dans ChatGPT](/fr/docs/mcp/#chatgptに添付したpdfを検査する)

Les transferts natifs dans **Claude** exigent une inscription au répertoire, un hôte approuvé et un compte éligible. Un connecteur personnalisé ne suffit pas. Activez les transferts de fichiers dans Claude. Les envois natifs sont désactivés par défaut et réservés aux profils admis par la passerelle avec `mcp:render`.

Si le transfert est activé, Claude accepte par envoi un ZIP, 1 à 10 fichiers non vides ou un PDF à examiner, et propose jusqu’à dix téléchargements par réponse.

À défaut, envoyez un ZIP depuis [l’application Web de Renderer](/fr/docs/web/) ou [par fragments](/fr/docs/mcp/#chunked-upload).

Par défaut, Renderer accepte 20 MiB par ZIP et 100 MiB au total après extraction de 500 fichiers au maximum.

La configuration fournie en exemple prévoit 20 MiB au total par import via l’agent et 200 MiB par téléchargement. Les limites du client et du serveur s’appliquent aussi. Ouvrez les liens protégés (PDF, ZIP TeX) dans le navigateur utilisé pour l’autorisation. Gardez-les privés et demandez un nouveau lien après expiration (dix minutes par défaut). Pour les gros fichiers, passez par l’interface web de Renderer.

## Gérer les connexions {#接続を管理する}

Ouvrez [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) dans le navigateur utilisé pour l’autorisation. Après expiration (30 jours au maximum), relancez la connexion depuis l’application.

- **Déconnecter** — Coupe cet accès et conserve vos documents. Utilisez ensuite **Oublier la connexion** pour effacer l’entrée.
- **Changer de mode de connexion** — Validez l’autre méthode sur la même instance avec le même compte. Vous ne pouvez ni élargir les droits ni prolonger la durée.
- **Se reconnecter** — En HTTPS, si nécessaire, validez les mêmes droits avec le compte initial et choisissez **Confirmer l’identification**.

La passerelle conserve les données de connexion, les identifiants de compte, les noms d’affichage fournis par Renderer le cas échéant, les autorisations et les justificatifs d’accès HTTPS chiffrés. La clé privée de l’agent reste sur votre serveur. La passerelle relaie sources, pièces jointes et résultats sans les conserver durablement. Consultez aussi la politique du service d’IA.

## Dépannage {#接続できないとき}

- Si deux pages de confirmation identiques s’ouvrent en même temps après l’authentification HTTPS, confirmez la connexion sur une seule des deux pages.
- **Impossible de vérifier la connexion à Renderer** — Vérifiez l’URL HTTPS publique, la version de Renderer et les paramètres du relais, puis réessayez.
- `agent_upgrade_required` / `renderer_upgrade_required` — Demandez à l’administrateur de mettre à jour l’agent et Renderer.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — L’import est désactivé. Demandez à l’administrateur de l’activer. [Pièces jointes de ChatGPT](/fr/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Vérifiez si l’origine du fichier est autorisée. [Pièces jointes de ChatGPT](/fr/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Si un lien expire, vérifiez que les fichiers n’ont pas déjà été importés avant de les joindre à nouveau. [Récupérer le résultat d’un import de pièce jointe](/fr/docs/mcp/#添付の取り込み結果を確認する)
- En cas de `gateway_busy`, attendez `retryAfterSeconds` secondes. Si la réponse manque, vérifiez le résultat avant de répéter une écriture.
- `SVG_NOT_RETRYABLE` — Ne relancez la création du SVG que si le PDF a réussi et que le SVG a échoué.
- `RETENTION_CONFLICT` — Vérifiez le mode de stockage et les protections en cours. Seul un résultat non protégé en mode individuel peut être épinglé. Seule une protection existante peut être levée. Pour modifier l’échéance, choisissez un résultat disponible, sans protection et qui n’est plus utilisé.
- Pour `invalid_client`, vérifiez l’adresse et enregistrez à nouveau l’application.
- Si le code est invalide, recommencez. Si **Hors ligne** s’affiche, faites vérifier l’agent.
- Pour **En maintenance** ou `429`, patientez. Après une interruption, vérifiez la tâche avant de la renvoyer.

## Administration du serveur {#管理者向けの操作}

- [Relier Renderer à la passerelle publique](/fr/docs/self-hosting/#ai-relay)
- [Pièces jointes de ChatGPT](/fr/docs/self-hosting/#chatgpt-attachments)
- [Exploiter sa propre passerelle publique](/fr/docs/self-hosting/#public-mcp-gateway)
