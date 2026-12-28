---
slug: security
category: Dépannage et sécurité
title: Sécurité des comptes et des documents
description: Protégez vos identifiants et vos fichiers et découvrez les limites d’accès au moteur de rendu et à l’administration.
navOrder: 71
updated: "2026-12-28"
since: "v1.0.0"
revision: "f8b1d4159b1b"
translatedFrom: "395636dd5b7c"
---

- Si une clé d’API est divulguée, demandez immédiatement à l’administrateur de la révoquer et d’en émettre une autre.
- Signalez les vulnérabilités au moyen du [formulaire privé de GitHub](https://github.com/n624-dev/latex-renderer/security/advisories/new). Évitez de publier les détails dans un ticket public.

## Identifiants {#資格情報}

- Ne placez aucune clé d’API dans les arguments de commande (visibles notamment avec `ps`), les URL, les dépôts Git, les journaux ou les conversations avec une IA.
- Pour les stocker localement, utilisez DPAPI sous Windows ou un fichier de mode `0600` lisible uniquement par son propriétaire sous Linux et macOS.
- Réservez les mots de passe du navigateur, les secrets OIDC et les cookies de session à leur usage prévu. Gardez les clés de la CLI et de l’API distinctes (`lrk_` et `lra_`).

## Projets {#プロジェクト}

Toutes les sources LaTeX et pièces jointes sont traitées comme des entrées non fiables. Les liens symboliques, l’accès au shell depuis TeX, l’exécution de commandes externes et les connexions réseau hors du conteneur sont désactivés. Respectez l’isolation, les délais et les limites applicables aux fichiers.

## Espaces publics et administration {#公開領域と管理領域}

**Autorisation de télécharger les fichiers d’entrée** — Avant d’autoriser le téléchargement des fichiers d’entrée d’autres utilisateurs, vérifiez le nom affiché ou le nom de la clé, l’identifiant et l’autorisation actuelle. Seuls les propriétaires peuvent autoriser séparément les administrateurs et les clés API d’administration. L’accès est désactivé par défaut, même avec `admin:*`. Le motif et le résultat de chaque téléchargement effectué via l’administration sont consignés. Si l’accès change avant la confirmation, rouvrez la fenêtre et vérifiez le réglage actuel. Le retrait de l’autorisation ne révoque pas la clé API.

Sans enregistrement direct sur disque, la limite est de 32 MiB par téléchargement. Pour les fichiers plus volumineux, utilisez un navigateur avec enregistrement direct ou la CLI d’administration en mode flux avec une clé autorisée séparément.

Même avec une autorisation de téléchargement, un utilisateur ayant le rôle Administrateur ne peut pas télécharger les fichiers d’entrée d’un compte ayant le rôle Propriétaire. Pour les télécharger via l’administration, l’utilisateur qui les examine dans le navigateur ou le compte associé à la clé API d’administration doit aussi avoir le rôle Propriétaire. L’utilisateur connecté dans le navigateur ou la clé utilisée doit disposer de sa propre autorisation de téléchargement.

Seuls les administrateurs et propriétaires actifs peuvent obtenir cet accès. La clé d’administration doit être valide et son compte de service doit être actif et appartenir à l’un de ces utilisateurs. Vous pouvez retirer cet accès même après l’expiration de la clé.

Les administrateurs peuvent émettre ou renouveler des clés de rendu pour les comptes de service des utilisateurs sans le rôle Propriétaire. Pour les comptes de service des propriétaires, seuls les propriétaires le peuvent. Avec `render:read:own`, la personne qui émet ou renouvelle la clé peut lister et lire les fichiers d’entrée de cet utilisateur et consulter ses résultats sans autorisation de téléchargement via l’administration. Le journal d’audit consigne les émissions et renouvellements réussis.

La documentation et les téléchargements publics, les pages authentifiées (`/app/` et `/admin/`) et l’API de rendu possèdent des routes distinctes sous une même origine HTTPS canonique.

- **Périmètre réseau.** Le seul point d’entrée du profil Cloudflare est Tunnel/Workers. Pour le profil standalone, il s’agit d’un proxy inverse TLS. Tous les services applicatifs écoutent sur l’interface de bouclage. L’API interne, SQLite et les sockets d’administration restent privés. Les espaces authentifiés sont exclus des index des moteurs de recherche.
- **Authentification et sessions du navigateur.** L’identification via un IdP externe exige une correspondance exacte de `provider + issuer + subject`. L’adresse électronique et le nom affiché ne permettent pas d’associer automatiquement des comptes. Le serveur peut révoquer immédiatement une session. Les requêtes qui modifient l’état exigent une correspondance exacte de `Origin` et un jeton CSRF propre à la session. Les mots de passe sont protégés par `scrypt` et un secret supplémentaire (pepper) appartenant à root. Pour les déploiements publics, ajoutez des limites de connexion et de fréquence sur le proxy ainsi que la protection DDoS du fournisseur. Seule l’identité vérifiée est liée après approbation. La demande exige la même origine et ne crée aucune session.
- **Remote MCP.** `/mcp`, le point de terminaison des jetons OAuth et les métadonnées de découverte sont accessibles publiquement. L’exécution d’outils exige un jeton Bearer de courte durée, d’audience et de portée limitées. L’autorisation utilise la session du navigateur de `/app/` et lie explicitement l’accès à un utilisateur existant et actif.
  - La réponse standard (`content`) ne contient que les identifiants limités au propriétaire, les états, les curseurs et les diagnostics bornés nécessaires pour continuer. Les chemins et diagnostics fournis par l’utilisateur sont renvoyés en tant que données non fiables, sans caractères de contrôle et avec des limites de longueur et de nombre.
  - Le contenu standard `content` et les journaux de diagnostic excluent les jetons OAuth, les clés d’API, les tickets, le base64 brut, les sources complètes, les journaux intégraux, les traces de pile, les identifiants subject d’Access et les chemins internes du serveur. Les PDF et journaux complets sont disponibles uniquement en lisant les ressources, avec un nouveau contrôle de propriété.

## Interface web de configuration locale {#local-setup-web-ui}

`n624-latex setup --gui` écoute uniquement sur un port aléatoire de `127.0.0.1` sur la machine locale.

- Le fragment (`#...`) de l’URL ouverte par la CLI contient un jeton de démarrage à usage unique. Le navigateur l’efface immédiatement de l’historique et l’échange contre une session de courte durée.
- Toutes les opérations de l’API exigent une correspondance exacte de `Origin`, une session Bearer et un jeton CSRF distinct. CORS est désactivé, l’en-tête Host et l’adresse de bouclage du client sont vérifiés et une CSP stricte, `frame-ancestors 'none'` et `no-store` sont appliqués.
- La clé saisie est transmise uniquement à l’opération d’enregistrement et est exclue des réponses d’état, de diagnostic et de conversion de test. L’interface se ferme après 30 minutes d’inactivité ou 2 heures après le démarrage.

## Clés de signature des tickets {#ticket-keys}

Renouvelez la clé dans la configuration du serveur. En temps normal, supprimez l’ancienne clé après 35 minutes. En cas de fuite, le propriétaire doit la révoquer immédiatement dans Administration → Système. Ses tickets en cours deviennent invalides. `n624-latex admin ticket-keys revoke --help`
