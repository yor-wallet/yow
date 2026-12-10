# DOOM | دوم — Hébergement sur Cloudflare Workers

> Écrit le 09/12/2026, quand Vercel a désactivé le site (`451 DEPLOYMENT_DISABLED`). Le même code tourne sur **Node.js** (Vercel, `next start`, tests, scripts) **et** sur un **Worker Cloudflare** : rien n'a été retiré, deux zones d'adaptation ont été ajoutées (`lib/db.ts`, `lib/runtime.ts`).
>
> **Statut (10/12/2026)** : le Worker **`doom` est déployé** sur `https://doom.amvora.workers.dev` (compte Cloudflare du propriétaire). La base répond par Hyperdrive (`/api/health` → `"db": true`), les fichiers statiques, les en-têtes de sécurité et les deux tâches planifiées sont en place. **Bloquant : le compte est sur le plan gratuit**, qui coupe chaque requête au bout de **10 ms de processeur** (réponse 503, `outcome: exceededCpu` dans les journaux ; mesuré : 7 requêtes sur 12) ; il faut **Workers Paid** (§1). Restent aussi les secrets que seul le propriétaire possède (§4). Ce qui n'a pas pu être vérifié est marqué **À vérifier** (§8).

## 1. Ce qu'il faut côté Cloudflare

| Besoin | Détail |
|---|---|
| Le compte Cloudflare **du propriétaire** | Identifiant `be226ddcd51edb97f40d505309f3bd53`, sous-domaine `workers.dev` : `amvora` (il était `dy-toure` le 09/12/2026 ; l'ancienne adresse `doom.dy-toure.workers.dev` ne répond plus, constaté le 10/12/2026 : à relire avec `GET /accounts/<id>/workers/subdomain` avant de donner l'adresse au propriétaire). Le compte contient aussi deux sites statiques (Workers `y` et `bank-muscat`) : **ne pas les toucher**. La connexion Cloudflare de l'outil de Claude (MCP) est liée à ce même compte. |
| Le plan **Workers Paid** (5 $ par mois) — **indispensable** | Mesuré le 09/12/2026 sur le compte du propriétaire, resté sur le plan gratuit : le dépôt du Worker (**19,3 Mo bruts, 4,3 Mo compressés**) a été accepté, mais **7 requêtes sur 12 ont été coupées par la limite de 10 ms de processeur** (`exceededCpu`, HTTP 503, corps vide) : afficher une page Next.js en demande davantage. Le plan payant donne 30 s par défaut et admet 10 Mo compressés. Souscription : `https://dash.cloudflare.com/?to=/:account/workers/plans`. Pas besoin de redéployer ensuite. |
| Un **jeton API** « Modifier les Cloudflare Workers » (voie A, §6) | Mon profil → Jetons API → Créer un jeton → modèle « Edit Cloudflare Workers », auquel ajouter **Compte → Hyperdrive → Modifier** si Claude doit créer la configuration de la base. Se donne à Claude **uniquement par le formulaire sécurisé** (jamais dans la conversation). Le jeton enregistré sur l'environnement « Doom » est injecté par le proxy dans les appels vers `api.cloudflare.com` ; avec wrangler, mettre `CLOUDFLARE_API_TOKEN=proxy-injected`. |
| L'**identifiant de compte** (32 caractères) | Visible dans l'adresse `dash.cloudflare.com/<identifiant>/…`. Pas un secret. À fournir à wrangler : `CLOUDFLARE_ACCOUNT_ID`. |
| Une configuration **Hyperdrive** (recommandé) | Voir §5. À créer par le propriétaire dans le tableau de bord : le mot de passe de la base n'a pas à passer par Claude. |

Un jeton « de compte » et un jeton « utilisateur » ne se vérifient pas par la même adresse : si `GET /user/tokens/verify` répond `Invalid API Token`, tester `GET /accounts/<identifiant>/tokens/verify` avant de conclure que le jeton est faux.

Le 09/12/2026, deux jetons saisis par le formulaire sécurisé ont été refusés (`Invalid API Token` sur `/user/tokens/verify`, `Invalid access token` sur `/accounts`) ; l'identifiant de compte, nécessaire pour tester un jeton « de compte », n'avait pas été donné : la cause reste inconnue. Erreurs de copie fréquentes sur un téléphone : coller l'identifiant du compte ou de la zone au lieu du jeton, la commande `curl` d'exemple, ou « Bearer … ». Un jeton fait environ 40 caractères (lettres, chiffres, `-` et `_`) et ne s'affiche qu'une seule fois.

## 2. Ce qui a changé dans le code

- **Adaptateur** : `@opennextjs/cloudflare` transforme le build Next.js 15 en Worker (`.open-next/`). Notre point d'entrée `cloudflare/worker.ts` l'enveloppe pour ajouter les **tâches planifiées**.
- **Base de données** (`lib/db.ts`) : un Worker ne peut pas réutiliser une connexion ouverte pendant une autre requête. `prisma` est donc, sur un Worker, un proxy qui donne à chaque appel le client de la requête en cours (créé à la première utilisation, 5 connexions au plus : la limite est de 6 simultanées). Prisma tourne alors en WebAssembly avec `@prisma/adapter-pg` (`pg` sur les sockets de Cloudflare). Le client lit `env.HYPERDRIVE.connectionString` s'il existe, sinon `DATABASE_URL`. **Sur Node rien ne change** ; `DOOM_DB_DRIVER=pg` fait tourner le même adaptateur sur Node (utilisé pour vérifier la suite de tests complète sur l'adaptateur).
- **`lib/runtime.ts`** : `runsOnWorkers()`, `cloudflareContext()`, `readPublicAsset()` (lit un fichier de `public/` : par la liaison `ASSETS` sur un Worker, sur le disque sur Node). Le **logo des reçus PDF** passe par là (un Worker n'a pas de disque).
- **`next.config.ts`** : `images.qualities: [75, 90]` (le gestionnaire d'images de Cloudflare refuse toute qualité non déclarée ; le logo utilise 90).
- **Fichiers statiques** : photos, icônes, polices et scripts sont servis par la liaison `ASSETS` (≈ 1 200 fichiers). En-têtes de cache : `public/_headers`.
- **Tâches planifiées** : `triggers.crons` de `wrangler.jsonc`, mêmes horaires que `vercel.json` (03:07 UTC agents, 02:00 UTC réservations). Le Worker appelle les mêmes routes `/api/cron/*` avec `Authorization: Bearer <CRON_SECRET>`.
- **Emplacement** : `placement.region = "aws:ap-south-1"` (Mumbai, comme Supabase) : une page fait plusieurs requêtes, à 1–3 ms chacune depuis là contre environ 30 ms depuis un centre de données à Oman.

## 3. Ce qui ne marche pas (encore) sur un Worker

| Fonction | Ce qui se passe | Contournement |
|---|---|---|
| Envoi d'une **image** depuis l'administration (produit, campagne) | Pas de bibliothèque d'images native dans `workerd` : l'écran répond « Le traitement des images n'est pas encore disponible sur cet hébergement » et **n'enregistre rien** (il ne dit plus « image illisible » à tort). | Importer les photos en ligne de commande depuis un poste Node : `npm run catalogue:photos -- --bundled --system` (écrit dans la base). Plus tard : la liaison Cloudflare Images. |
| Écran **Import des lots de photos** | Une note renvoie à la ligne de commande (les lots sont lus sur le disque). | Idem. |
| Optimisation `/_next/image` | Désactivée : l'original est servi. Sans effet visible : les photos des produits sont déjà fournies en WebP/AVIF et en plusieurs largeurs. | Liaison `IMAGES` plus tard. |
| `STORAGE_DRIVER=local` | Inutilisable (pas de disque). | `supabase`, déjà réglé dans `wrangler.jsonc`. |

Les scripts en ligne de commande (`npm run catalogue:*`, `db:seed`, etc.) ne sont pas concernés : ils tournent sur Node.

## 4. Variables et secrets

À saisir dans le tableau de bord (Workers & Pages → `doom` → Paramètres → Variables et secrets). Les secrets se saisissent avec le type **Secret** : Claude ne les voit jamais.

**État au 09/12/2026** — déjà en place : `SESSION_SECRET` et `CRON_SECRET` (générés au hasard dans le conteneur et posés par `wrangler secret bulk`, valeurs jamais affichées), `APP_URL` et `SUPABASE_URL` (dans `wrangler.jsonc`), la base (Hyperdrive, §5). **À saisir par le propriétaire** : `KYC_ENCRYPTION_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, et pour les e-mails `BREVO_API_KEY` + `MAIL_FROM` (+ `MAIL_FROM_NAME`). Sans `SUPABASE_SERVICE_ROLE_KEY`, le catalogue s'affiche (les liens de photos publiques n'en ont pas besoin) mais l'envoi de photos par l'administration et les pièces d'identité échouent avec un message clair ; sans `KYC_ENCRYPTION_KEY`, la vérification d'identité et les cartes cadeaux échouent de même.

| Nom | Type | Remarque |
|---|---|---|
| `DATABASE_URL` | Secret | Voir §5. **Inutile** : la liaison Hyperdrive est en place. |
| `SESSION_SECRET` | Secret | **Posé.** Signe les jetons de courte durée (liens signés). En générer un nouveau invalide ceux en cours. `openssl rand -base64 48`. |
| `KYC_ENCRYPTION_KEY` | Secret | **Doit être la même que sur Vercel.** Au 09/12/2026 la base contient 3 documents d'identité chiffrés et 1 numéro de pièce chiffré (1 client) ; aucune carte cadeau. Avec une autre clé ils deviennent illisibles : le client devrait renvoyer ses pièces. Si la clé Vercel est introuvable (variable « sensible » = illisible une fois saisie), le dire au propriétaire avant de basculer. |
| `CRON_SECRET` | Secret | **Posé.** Protège les routes `/api/cron/*` (sans lui : 401, vérifié). |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret | Stockage des fichiers (photos envoyées, pièces d'identité). |
| `BREVO_API_KEY` | Secret | E-mails. Une clé « sensible » de Vercel n'est pas relisible : en recréer une dans Brevo. Le blocage d'IP de Brevo doit **rester désactivé** (un Worker n'a pas d'adresse IP fixe). |
| `APP_URL` | Variable | **Posée** dans `wrangler.jsonc` : `https://doom.amvora.workers.dev`. Adresse publique **exacte** du site, sans « / » final. Sert aux liens, aux reçus et aux contrôles d'origine des formulaires : fausse, les connexions sont refusées. **À changer dans `wrangler.jsonc` (pas dans le tableau de bord, où le déploiement suivant la remettrait)** quand un domaine propre sera branché. |
| `SUPABASE_URL` | Variable | **Posée** dans `wrangler.jsonc` : `https://ommilnumhbsfgwfinzsd.supabase.co` (adresse publique du projet). |
| `MAIL_FROM`, `MAIL_FROM_NAME` | Variables | Recopier celles de Vercel (l'expéditeur doit être validé dans Brevo). |
| Passerelles de paiement, FLEX, adresses crypto publiques | Variables / secrets | Seulement celles déjà configurées en production ; une passerelle non configurée s'affiche « indisponible » (jamais simulée). |

Déjà fixés par `wrangler.jsonc` : `STORAGE_DRIVER=supabase`, `NODE_ENV=production`, `APP_URL`, `SUPABASE_URL`. `ADMIN_EMAIL` / `ADMIN_PASSWORD` ne servent qu'au script d'amorçage : inutiles ici.

## 5. Base de données (Supabase)

Recommandé : **Hyperdrive** (pooling et poignée de main TLS faits près de la base ; recommandé par Cloudflare pour Supabase).

1. Supabase → Project Settings → Database → **Direct connection** (la chaîne avec le mot de passe).
2. Cloudflare → Stockage et bases de données → **Hyperdrive** → *Créer une configuration* → coller la chaîne → **désactiver le cache des requêtes** (`--caching-disabled` en ligne de commande, ou `caching` dans l'API : Cloudflare ne documente pas ce réglage dans le tableau de bord, qui ne propose que la taille du pool. Sans ordinateur, c'est donc Claude qui crée la configuration, avec un jeton autorisé à modifier Hyperdrive). **Obligatoire pour une boutique** : le cache par défaut resservirait pendant une minute des stocks, des prix ou un solde de portefeuille périmés, et ne s'invalide pas à l'écriture. Contrôle : `wrangler hyperdrive get <identifiant>` doit montrer le cache désactivé.
3. Donner l'**identifiant** de la configuration (pas un secret) : il s'ajoute à `wrangler.jsonc` :

   ```jsonc
   "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "<identifiant>" }]
   ```

**Mise en place réelle (09/12/2026)** :

- Hyperdrive `doom-supabase`, identifiant `d3ebabc46342442fb6bb88746e5d5edb`, **cache des requêtes désactivé** (créé par l'API avec `caching.disabled: true`), lié dans `wrangler.jsonc` sous le nom `HYPERDRIVE`. `lib/db.ts` lit `env.HYPERDRIVE.connectionString`.
- Le Worker ne se connecte pas avec le rôle propriétaire (`doom_app`) mais avec un rôle dédié **`doom_worker`** : `LOGIN`, ni superutilisateur ni droit de créer, **30 connexions au plus** (la base en admet 60), et seulement `SELECT, INSERT, UPDATE, DELETE`. Les migrations Prisma restent faites par `doom_app` (`DIRECT_URL`). Les tables créées plus tard par `doom_app` donnent automatiquement ces droits à `doom_worker` (`ALTER DEFAULT PRIVILEGES FOR ROLE doom_app …`). Si une table créée par un autre rôle ne se lit pas : `grant select, insert, update, delete on all tables in schema public to doom_worker;`.
- Le mot de passe de `doom_worker` n'a jamais transité par la conversation : le rôle a été créé avec son empreinte SCRAM-SHA-256 (`CREATE ROLE … PASSWORD 'SCRAM-SHA-256$4096:…'`, que PostgreSQL accepte telle quelle). Pour le changer : `alter role doom_worker password '…'` puis mettre à jour la configuration Hyperdrive.
- Contrôle : `GET /api/health` répond `{"ok":true,"db":true,"latencyMs":≈110}` depuis le Worker en ligne ; le Worker s'exécute à Mumbai (`cf-placement: remote-BOM`), à côté de la base.

Sans Hyperdrive : secret `DATABASE_URL` avec la chaîne du pooler Supabase. **À vérifier** : `workerd` valide le certificat du serveur contre les autorités publiques (l'option `sslmode=no-verify` de `pg` n'a aucun effet là) ; si la base présente un certificat qu'il ne connaît pas, la connexion échoue. Hyperdrive accepte aussi une autorité personnalisée (`--ca-certificate-id`, `--sslmode verify-full`).

## 6. Déployer

### Voie A — avec un jeton API (Claude déploie)

```bash
npm ci
export CLOUDFLARE_ACCOUNT_ID=<identifiant du compte>
export CLOUDFLARE_API_TOKEN=proxy-injected      # le proxy met le vrai jeton ; hors de ce conteneur : le vrai jeton
npm run cf:deploy        # opennextjs-cloudflare build && wrangler deploy
```

Puis : noter l'adresse `https://doom.<sous-domaine>.workers.dev` (`GET /accounts/<id>/workers/subdomain` donne le sous-domaine ; il se crée au premier Worker), la mettre dans `APP_URL` (`vars` de `wrangler.jsonc`) et redéployer.

### Voie B — sans jeton : Cloudflare construit le site depuis GitHub (« Workers Builds »)

Le propriétaire fait tout dans son tableau de bord ; aucun secret ne passe par Claude, et Cloudflare crée lui-même le jeton de déploiement.

1. **Plan** : Workers Paid (§1).
2. **Base** : Hyperdrive sans cache de requêtes (§5). **Cette étape n'existe que par la ligne de commande ou l'API** : la voie B ne dispense donc ni d'un jeton (avec « Hyperdrive : Modifier ») ni d'un ordinateur pour elle. Sans Hyperdrive : le secret `DATABASE_URL` (§4), avec la réserve du dernier paragraphe du §5 (très probablement refusé par `workerd` : Supabase signe avec sa propre autorité de certification).
3. **Créer le Worker** : Workers & Pages → Créer → *Importer un dépôt* → autoriser l'application GitHub de Cloudflare sur `yor-wallet/yow`, puis :
   - nom du Worker : **`doom`**. Il doit être identique au champ `name` de `wrangler.jsonc`, sinon le build s'arrête avec « The name in your Wrangler configuration file … must match the name of your Worker » ;
   - branche : `claude/doom-ecommerce-platform-nmtfab` (la branche proposée par défaut, `main`, ne contient pas ce code) ;
   - commande de build : `npm run cf:build` ; commande de déploiement : `npx wrangler deploy` (celle par défaut) ; dossier racine : `/`. Cloudflare utilise la version de Wrangler de `package.json`.
4. **Variables et secrets d'exécution** (§4) : Paramètres → Variables et secrets du Worker, **pas** « Variables de build » (celles-là n'existent pas pendant l'exécution). `keep_vars` est activé dans `wrangler.jsonc` : un déploiement n'efface plus les variables saisies dans le tableau de bord (les secrets n'ont jamais été effacés).
5. **Liaison Hyperdrive** : le champ `hyperdrive` de `wrangler.jsonc` (§5, point 3) est la seule configuration qui doit passer par Git : le propriétaire donne l'identifiant, Claude l'ajoute et l'envoie.
6. **Adresse** : après le premier déploiement, saisir `APP_URL` (`https://doom.<sous-domaine>.workers.dev`) dans les variables du Worker, puis *Déployer*.

À savoir :

- **Chaque envoi sur la branche choisie redéploie le site en production.** Claude n'y envoie qu'après les tests. Pour garder la main sur le moment de la mise en ligne, choisir dans Paramètres → Builds une branche dédiée, mise à jour seulement sur ordre du propriétaire.
- Un build à froid (comme sur Cloudflare : aucun fichier `.env.local`, base injoignable) a été essayé le 09/12/2026 : il réussit en 74 s. Aucune variable n'est nécessaire à la construction : les pages sont rendues à la demande, seules 8 pages sont prérendues et aucune ne lit la base.

### Voie C — depuis le conteneur de Claude (le proxy réécrit l'en-tête `Authorization`)

Dans le conteneur cloud de Claude, un proxy injecte le jeton Cloudflare du propriétaire en **remplaçant** l'en-tête `Authorization` de **tous** les appels vers `api.cloudflare.com` (vérifié : même avec un faux en-tête, c'est le vrai jeton qui part). C'est pratique, sauf pour une étape : **le dépôt des fichiers statiques** est authentifié par un jeton temporaire que Cloudflare renvoie à la création de la session de dépôt ; le proxy le remplace par le jeton API et Cloudflare répond `401 Unauthorized` (`POST …/workers/assets/upload`). `wrangler deploy` échoue donc à cette étape (« Asset upload failed. Retrying… », puis « Unauthorized »).

Contournement, sans rien sortir du proxy : `scripts/cloudflare/deploy.sh` (1) construit le site à froid, (2) demande à Cloudflare, par le proxy, quels fichiers lui manquent, (3) **seulement s'il en manque** : crée un Worker relais temporaire (`doom-relay`, sans aucun identifiant Cloudflare, protégé par un secret aléatoire dans son chemin) qui retransmet les envois de fichiers avec le jeton temporaire intact, y envoie les fichiers, puis le supprime, (4) lance `wrangler deploy`, qui trouve alors tous les fichiers déjà là (« No updated asset files to upload ») et finit avec le jeton API, sans difficulté.

```bash
CLOUDFLARE_ACCOUNT_ID=be226ddcd51edb97f40d505309f3bd53 scripts/cloudflare/deploy.sh
```

Les dépendances du script (`hash-wasm`, `mime`) sont dans `scripts/cloudflare/package.json`, à part du site. Hors de ce conteneur, `npm run cf:deploy` suffit : le relais n'est utile que derrière un proxy de ce genre.

Le 09/12/2026 : 951 fichiers (18,9 Mo) déposés en 3 s par ce chemin, puis `wrangler deploy` réussi. Le relais a été supprimé après usage.

### Essai local

Dans `workerd` : `npm run cf:build && npm run cf:preview -- --port 3000` (variables dans `.dev.vars`, ignoré par Git).

## 7. Comment ça a été vérifié (09/12/2026)

- `tsc` : propre ; build OpenNext : réussi (`wrangler deploy --dry-run` : 19 285 Kio, 4 346 Kio compressés, configuration acceptée).
- **Navigateur sur le Worker local** (`E2E_TARGET=cloudflare BASE_URL=http://localhost:3000 npx playwright test …`, iPhone SE, iPad mini, PC) : la suite complète passe ; les seuls tests ignorés sur Cloudflare sont ceux qui lisent le disque ou traitent une image (`onCloudflare` dans `tests/e2e/admin.spec.ts`) ; ils sont remplacés par des tests qui vérifient le message honnête.
- **Tests unitaires** sur le moteur natif **et** sur l'adaptateur `pg` (`DOOM_DB_DRIVER=pg`) : mêmes résultats (transactions sérialisables, violations d'unicité).
- Nouveau test navigateur `tests/e2e/receipts.spec.ts` : le reçu PDF d'un portefeuille se télécharge (`%PDF-`, logo intégré), son propriétaire seul peut l'obtenir.
- **Build à froid** (sans `.env.local`, base injoignable) : réussi en 74 s ; `wrangler deploy --dry-run` accepte la configuration avec `keep_vars` (19 285 Kio, 4 344 Kio compressés).

### En ligne (09/12/2026, plan gratuit)

- `GET /api/health` → `{"ok":true,"db":true,"latencyMs":109}` : la base répond par Hyperdrive avec le rôle `doom_worker`.
- Fichiers statiques servis depuis le dépôt de Cloudflare avec les bons en-têtes (`/_next/static/*` : `immutable`, 1 an ; `sw.js` : jamais mis en cache ; `/offline.html` : 200 direct, sans redirection : `html_handling: "none"`).
- `/api/cron/agents` et `/api/cron/reservations` sans secret : 401. Horaires planifiés posés : `7 3 * * *` et `0 2 * * *` (UTC). Secrets présents (noms) : `CRON_SECRET`, `SESSION_SECRET`. Aperçus d'adresses désactivés (`preview_urls: false`).
- Accueil, fiches produit, catégories, promotions, recherche, panier : **200 quand la requête tient dans 10 ms de processeur, 503 sinon** (journaux de `wrangler tail` : `outcome: exceededCpu`, `cpuTime: 10`). C'est la limite du plan gratuit (§1), pas un défaut du code.
- `/fr` renvoie vers `/en` : voulu (langues proposées : arabe et anglais, décision du propriétaire).

## 8. À vérifier après le passage au plan payant

0. **Plan Workers Paid actif** : toutes les pages répondent 200 (plusieurs essais de suite, accueil `/ar` compris), plus aucun `exceededCpu` dans `wrangler tail`.
1. ~~Connexion à Supabase depuis un vrai Worker~~ : fait (`/api/health`, §7). Reste : se connecter, passer une commande de test.
2. `APP_URL` correct : connexion, déconnexion, un formulaire d'administration.
3. Une tâche planifiée : `wrangler tail` à 02:00 UTC, ou l'appeler à la main avec `Authorization: Bearer <CRON_SECRET>`.
4. Le reçu PDF avec logo sur le Worker en ligne ; la lecture d'un document d'identité existant (clé `KYC_ENCRYPTION_KEY` identique).
5. Latence réelle (avec et sans `placement`), et les journaux (observabilité activée).
6. Un envoi d'e-mail réel (Brevo).
7. Voie B : la première construction sur l'infrastructure de Cloudflare (version de Node par défaut — sinon la variable de build `NODE_VERSION=22` —, mémoire et durée du build, `npm ci` automatique).

## 9. Revenir à Vercel

Le code reste compatible : lever le blocage dans le compte `yordigitalefinance`, reconnecter Vercel avec ce compte, puis suivre `docs/DEPLOYMENT.md`. Les deux hébergements peuvent coexister (un seul à la fois sur le domaine).
