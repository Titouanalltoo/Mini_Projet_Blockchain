# AG Copropriété on-chain - ERC-20 & Whitelist

Smart contract de gestion des votes d'une **Assemblée Générale de copropriété** :
1 jeton ERC-20 = 1 tantième. Pour voter, un copropriétaire **dépose** ses jetons sur le contrat
(Pour / Contre / Abstention). À la clôture, le syndic fige le résultat du procès-verbal et les jetons
sont **restitués automatiquement** aux portefeuilles d'origine.

> Déploiement cible : **testnet Sepolia uniquement** (chainId 11155111). Aucun réseau mainnet n'est
> configuré, les scripts et le front refusent tout autre réseau que Sepolia ou le nœud Hardhat local.

---

## Stack

| Couche | Choix |
|---|---|
| Smart contracts | Solidity 0.8.28, OpenZeppelin Contracts 5.x (ERC20, AccessControl, Ownable, ReentrancyGuard) |
| Outillage | Hardhat 2 + hardhat-toolbox (ethers v6, chai, gas-reporter, verify) |
| Front | HTML/CSS/JS statique + ethers v6 + extension Trust Wallet (détection EIP-6963) (aucun back-end : la blockchain est le back-end) |
| Réseau | Sepolia (testnet Ethereum PoS) / Hardhat Network en local |

## Architecture des contrats

```
contracts/
├── interfaces/ICoproWhitelist.sol   interface lue par le jeton (estWhitelist)
├── CoproToken.sol                   gestionnaire du jeton ERC-20 (tantièmes, 0 décimale)
├── CoproWhitelist.sol               registre : whitelist <-> tantièmes, rôles, Ownable
└── AssembleeGenerale.sol            moteur de vote / restitution (contrat principal)
```

```
                 hérite                         déploie (new) dans son constructeur
CoproWhitelist ◄───────── AssembleeGenerale ─────────────────────────► CoproToken (ERC-20)
 (Ownable,                 (ReentrancyGuard)                              │
  AccessControl)                 ▲                                         │ _update() interroge
                                 └──────── estWhitelist(to) ───────────────┘
```

* **Un seul déploiement** : `AssembleeGenerale` crée son propre `CoproToken` ; le jeton ne fait confiance
  qu'à ce contrat (`assemblee` immuable) pour `mint`, `burn` et les transferts.
* **Constructeur** : `syndic`, `immatriculation`, `adresse`, `referenceAG`, `nomJeton`, `symboleJeton`.

### Rôles

| Rôle | Détenteur | Droits |
|---|---|---|
| `owner` + `DEFAULT_ADMIN_ROLE` + `SYNDIC_ROLE` | syndic en titre | whitelist, mint initial, création/clôture des résolutions, infos copro |
| `COPROPRIETAIRE_ROLE` | chaque adresse whitelistée | voter en déposant ses jetons |

`transferOwnership(nouveauSyndic)` déplace automatiquement les trois rôles (passage de relais entre syndics).
`renounceOwnership` est désactivé (une copropriété a toujours un syndic).

### Cycle de vie

1. **Inscription** - `ajouterCoproprietaire(adresse, tantiemes, lot)` (ou en lot) : whitelist + rôle + **mint exact** des tantièmes.
2. **Résolution** - `creerResolution(titre, description, majorite, dateLimite)` → statut `EnCours`.
3. **Vote** - le copropriétaire fait `token.approve(AG, solde)` puis `voter(id, choix)` : la totalité de ses
   tantièmes est transférée (`transferFrom`) sur le contrat et comptée.
4. **Clôture** - `cloturerResolution(id)` : calcul du résultat → `Approuvee` / `Rejetee` / `Cloturee`
   (aucun suffrage exprimé), puis restitution automatique des jetons.

### Règles de majorité (loi du 10 juillet 1965)

| Majorité | Règle implémentée |
|---|---|
| Article 24 | Pour > Contre (abstentions non comptées) |
| Article 25 | Pour > 50 % du total des tantièmes de la copropriété |
| Article 26 | majorité des copropriétaires en nombre **et** Pour ≥ 2/3 des tantièmes |

### Sécurité & verrouillage

* **Réentrance** : `voter`, `cloturerResolution`, `restituerJetons` sont `nonReentrant` et suivent
  Checks-Effects-Interactions (le curseur de restitution avance avant les transferts).
* **Whitelist dans le jeton** : le hook `_update` d'OpenZeppelin v5 (point de passage unique de mint /
  transfer / transferFrom) refuse tout destinataire non whitelisté.
* **Pas de marché parallèle des tantièmes** : un transfert compte → compte n'est possible que s'il est
  initié par le contrat d'AG (dépôt de vote, restitution, cession de lot actée par le syndic).
* **Registre figé pendant un vote** : impossible d'ajouter/radier/modifier des tantièmes tant qu'une
  résolution est ouverte ou que des jetons restent à restituer (le total servant aux art. 25/26 ne bouge pas).
* Double vote impossible, date limite optionnelle, erreurs personnalisées (`error AG__...`).

### Optimisation du gas

* Structs **packés** : `Resolution` tient ses données numériques sur 3 slots (`uint128`/`uint64`/`uint32` +
  enums), `Depot` sur 1 slot, fiche copropriétaire (tantièmes + index + flag) sur 1 slot.
* Restitution : on ne boucle **que sur les votants** de la résolution (`address[]` par résolution), pas sur
  toute la whitelist ; **curseur** + traitement **par lots** (`LOT_RESTITUTION = 150` dans la tx de clôture,
  le reste via `restituerJetons(id, taille)` appelable par n'importe qui) → jamais bloqué par le gas limit.
* Radiation en O(1) (swap & pop), `custom errors` au lieu de chaînes, `unchecked` là où le dépassement est
  impossible, `immutable` pour l'adresse du jeton, optimizer + viaIR.

Mesures (Hardhat local) :

| Opération | Gas |
|---|---|
| Déploiement (AG + jeton) | ~4 200 000 |
| Inscription de 4 copropriétaires (1 tx) | ~594 000 |
| `approve` | ~46 000 |
| `voter` (premier votant / suivants) | ~180 000 / ~111 000 |
| `cloturerResolution` avec 4 votants | ~200 000 (≈ +25 000 par votant) |

---

## Installation

```bash
npm install
npm run compile
npm test          # 24 tests
```

> **Windows** : si les tests échouent avec `Invalid Chai property: revertedWithCustomError`, lancez-les depuis
> un terminal dont le chemin commence par `C:\` en majuscule (bug connu de casse de lecteur sous Node).

## Démo locale

```bash
npm run node            # terminal 1 : nœud Hardhat (chainId 31337, 20 comptes à 10 000 ETH)
npm run deploy:local    # terminal 2
npm run seed:local      # inscrit les comptes #1..#4 (320/280/250/150 tantièmes) + 1 résolution
npm run front           # http://localhost:8091
```

Dans Trust Wallet (ou tout wallet EVM) : ajouter le réseau `http://127.0.0.1:8545` (chainId 31337) et importer les clés privées
affichées par `npm run node` (compte #0 = syndic, #1..#4 = copropriétaires).

## Déploiement sur Sepolia

### Méthode recommandée : depuis le site, signé par Trust Wallet (aucune clé dans un fichier)

1. `npm run front` → ouvrir `http://localhost:8091` dans Chrome, extension Trust Wallet sur **Sepolia**.
2. « Connecter Trust Wallet » avec le compte qui a les SepoliaETH : comme aucun contrat n'existe encore,
   le site affiche **« Créer la copropriété »** → remplir les infos → **Déployer avec Trust Wallet** → signer.
   Ce compte devient le syndic.
3. Le site affiche un **lien `…?ag=0x…`** à envoyer à l'équipe, et propose de **télécharger `sepolia.json`** :
   le placer dans `frontend/deployments/` et le commiter pour que le site ouvre ce contrat automatiquement.
4. Inscrire les copropriétaires (adresses Trust Wallet de l'équipe) depuis l'**Espace syndic**, puis créer les résolutions.

### Alternative en ligne de commande (Hardhat)

Le script Node ne peut pas utiliser l'extension du navigateur : il lui faut la clé dans un `.env`.

1. `cp .env.example .env` puis remplir :
   * `PRIVATE_KEY` **ou** `MNEMONIC` : clé privée ou phrase secrète du compte **Trust Wallet de test** qui possède les SepoliaETH (il devient le syndic) ;
   * `SEPOLIA_RPC_URL` : optionnel (Alchemy/Infura), sinon RPC public ;
   * `ETHERSCAN_API_KEY` : optionnel, pour publier le code source vérifié ;
   * `COPRO_*`, `TOKEN_*` : infos de la copropriété ;
   * `COPROPRIETAIRES` : `0xAdresse:tantiemes:Lot;0xAdresse:tantiemes:Lot;...`
2. `npm run deploy:sepolia` → écrit `deployments/sepolia.json` et `frontend/deployments/sepolia.json`.
3. `npm run seed:sepolia` → inscrit les copropriétaires et crée une première résolution.
4. `npm run front` → ouvrir `http://localhost:8091` dans Chrome avec l'extension Trust Wallet sur Sepolia.

Le fichier `.env` est ignoré par git : **ne jamais commiter la clé privée.**
Les copropriétaires ont besoin d'un peu de SepoliaETH pour payer le gas de leurs votes (faucet Sepolia).

## Utilisation du front

* **Copropriétaire** : voit ses tantièmes, vote Pour / Contre / Abstention (2 transactions : `approve` puis `voter`),
  suit la restitution de ses jetons et consulte le procès-verbal détaillé de chaque résolution.
* **Syndic** : crée les résolutions (art. 24/25/26, date limite optionnelle), inscrit/radie les copropriétaires,
  clôture les votes, met à jour la référence d'AG, transfère la propriété au nouveau syndic.
* **Visiteur / notaire** : lecture seule de toutes les résolutions et de leurs résultats.

## Limites connues

* Un copropriétaire engage **tous** ses jetons sur une résolution : il ne peut voter la suivante qu'après la
  clôture de la précédente (choix imposé par le sujet : « réutilisés pour la résolution suivante »).
  Le syndic ouvre donc les résolutions une par une pendant l'AG.
* Les votes sont publics (adresses et choix visibles on-chain) - conforme au PV d'AG qui nomme opposants et abstentionnistes.
* Pas de vote par procuration (piste d'amélioration : délégation de jetons à un mandataire whitelisté).

## Trust Wallet (wallet de l'équipe)

1. Extension Chrome Trust Wallet → **Paramètres → Paramètres du développeur → activer les réseaux de test**.
2. Sélectionner le réseau **Sepolia** (le bouton « Basculer sur Sepolia » du front le fait aussi, et ajoute le réseau s'il est inconnu).
3. Chaque membre de l'équipe copie son adresse Ethereum (Recevoir → ETH) : le syndic l'inscrit via `COPROPRIETAIRES` ou l'espace syndic.
4. Chaque copropriétaire a besoin d'un peu de SepoliaETH pour le gas (le syndic peut lui en envoyer).

Si MetaMask est aussi installé, le front choisit quand même Trust Wallet (standard EIP-6963, puis `window.trustwallet`).

## Site en ligne (GitHub Pages)

Le site est 100 % statique (la blockchain sert de back-end) : il est publié automatiquement sur
GitHub Pages par le workflow [.github/workflows/pages.yml](.github/workflows/pages.yml) à chaque push sur `main`
(tests des contrats → export ABI/bytecode → publication du dossier `frontend/`).

Activation (une seule fois) : dépôt GitHub → **Settings → Pages → Source : GitHub Actions**.
URL : `https://<utilisateur>.github.io/Mini_Projet_Blockchain/`

Le syndic ouvre cette URL, déploie la copropriété avec Trust Wallet, puis envoie le lien d'invitation
(`…/Mini_Projet_Blockchain/?ag=0x…`) aux copropriétaires.
