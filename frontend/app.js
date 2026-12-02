/* global ethers */
"use strict";

// ---------------------------------------------------------------------------
// Réseaux autorisés (aucun mainnet)
// ---------------------------------------------------------------------------
const RESEAUX = {
  11155111: { nom: "sepolia", label: "Sepolia", explorer: "https://sepolia.etherscan.io", hex: "0xaa36a7" },
  31337: { nom: "localhost", label: "Hardhat local", explorer: null, hex: "0x7a69" },
};

const CHOIX = { 1: "Pour", 2: "Contre", 3: "Abstention" };
const STATUTS = [
  { label: "En cours", css: "encours" },
  { label: "Approuvée", css: "ok" },
  { label: "Rejetée", css: "ko" },
  { label: "Clôturée (sans décision)", css: "neutre" },
];
const MAJORITES = ["Art. 24 - voix exprimées", "Art. 25 - majorité absolue", "Art. 26 - double majorité"];

const MESSAGES_ERREURS = {
  AccessControlUnauthorizedAccount: "Action non autorisée pour votre rôle.",
  Whitelist__AdresseInvalide: "Adresse invalide.",
  Whitelist__DejaInscrit: "Ce copropriétaire est déjà inscrit.",
  Whitelist__NonInscrit: "Adresse absente de la liste blanche.",
  Whitelist__TantiemesInvalides: "Nombre de tantièmes invalide.",
  Whitelist__VoteEnCours: "Registre figé : une résolution est ouverte ou des jetons restent à restituer.",
  Whitelist__RenonciationInterdite: "Une copropriété doit toujours avoir un syndic.",
  AG__ResolutionInconnue: "Résolution inconnue.",
  AG__ResolutionNonOuverte: "Cette résolution n'est plus ouverte au vote.",
  AG__ResolutionNonCloturee: "La résolution n'est pas encore clôturée.",
  AG__DateLimiteDepassee: "La date limite de vote est dépassée.",
  AG__DateLimiteInvalide: "La date limite doit être dans le futur.",
  AG__ChoixInvalide: "Choix de vote invalide.",
  AG__DejaVote: "Vous avez déjà voté sur cette résolution.",
  AG__AucunJetonDisponible: "Aucun jeton disponible : vos tantièmes sont engagés sur une autre résolution non clôturée.",
  AG__RestitutionTerminee: "Tous les jetons ont déjà été restitués.",
  AG__TitreVide: "Le titre est obligatoire.",
  CoproToken__DestinataireNonWhitelist: "Destinataire hors liste blanche.",
  CoproToken__TransfertDirectInterdit: "Les transferts directs de tantièmes sont interdits.",
  ERC20InsufficientAllowance: "Autorisation (approve) insuffisante : le copropriétaire doit d'abord autoriser le contrat.",
  AG__ClotureReserveeAuSyndic: "Seul le syndic peut clôturer avant la date limite.",
  AG__NonInscrit: "Ce copropriétaire n'est plus inscrit.",
  Mandat__MandataireInvalide: "Mandataire invalide : ni vous-même, ni le syndic.",
  Mandat__LimiteAtteinte: "Ce mandataire représente déjà 3 copropriétaires (limite légale).",
  Mandat__AucunMandat: "Vous n'avez donné aucun mandat.",
  Mandat__NonMandataire: "Vous n'êtes pas le mandataire de ce copropriétaire.",
};

const S = {
  provider: null, signer: null, compte: null, chainId: null,
  dep: null, ag: null, token: null, iface: null,
  estSyndic: false, estCopro: false, owner: null,
};

const $ = (id) => document.getElementById(id);
const court = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "-");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
let toastTimer;
function toast(msg, type = "", duree = 6000) {
  const t = $("toast");
  t.innerHTML = msg;
  t.className = `toast ${type}`;
  clearTimeout(toastTimer);
  if (duree) toastTimer = setTimeout(() => t.classList.add("hidden"), duree);
}

function alerte(html) {
  const a = $("alerte");
  if (!html) return a.classList.add("hidden");
  a.innerHTML = html;
  a.classList.remove("hidden");
}

function lienTx(hash) {
  const ex = RESEAUX[S.chainId]?.explorer;
  return ex ? `<a href="${ex}/tx/${hash}" target="_blank" rel="noopener">voir la transaction</a>` : court(hash);
}

function messageErreur(e) {
  if (e?.code === "ACTION_REJECTED" || e?.code === 4001) return "Transaction refusée dans le wallet.";
  const data = e?.data || e?.error?.data || e?.info?.error?.data || e?.revert?.data;
  if (e?.revert?.name) return MESSAGES_ERREURS[e.revert.name] || e.revert.name;
  if (typeof data === "string" && S.iface) {
    try {
      const err = S.iface.parseError(data);
      if (err) return MESSAGES_ERREURS[err.name] || err.name;
    } catch (_) { /* ignore */ }
  }
  return e?.shortMessage || e?.reason || e?.message || String(e);
}

/** Envoie une transaction et suit son statut. */
async function envoyer(libelle, fn) {
  try {
    toast(`${libelle} : confirmez dans Trust Wallet…`, "", 0);
    const tx = await fn();
    toast(`${libelle} : transaction envoyée, en attente de minage… (${lienTx(tx.hash)})`, "", 0);
    await tx.wait();
    toast(`${libelle} : confirmé (${lienTx(tx.hash)})`, "succes");
    await rafraichir();
    return true;
  } catch (e) {
    console.error(e);
    toast(`${libelle} - échec : ${esc(messageErreur(e))}`, "erreur", 9000);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Détection du wallet : Trust Wallet en priorité
//   1. EIP-6963 (standard multi-wallets : évite le conflit si MetaMask est aussi installé)
//   2. window.trustwallet (injecté par l'extension Trust Wallet)
//   3. window.ethereum (Trust Wallet "portefeuille par défaut", navigateur dApp mobile, autre wallet)
// ---------------------------------------------------------------------------
const WALLETS_6963 = [];
window.addEventListener("eip6963:announceProvider", (e) => WALLETS_6963.push(e.detail));
window.dispatchEvent(new Event("eip6963:requestProvider"));

function trouverWallet() {
  const trust = WALLETS_6963.find((w) => /trust/i.test(w.info?.rdns || "") || /trust/i.test(w.info?.name || ""));
  if (trust) return { eip1193: trust.provider, nom: "Trust Wallet" };
  if (window.trustwallet) return { eip1193: window.trustwallet, nom: "Trust Wallet" };
  if (window.ethereum) {
    const estTrust = window.ethereum.isTrust || window.ethereum.isTrustWallet;
    return { eip1193: window.ethereum, nom: estTrust ? "Trust Wallet" : "wallet du navigateur" };
  }
  return null;
}

let ecouteursPoses = false;
function poserEcouteurs() {
  if (ecouteursPoses || !S.wallet) return;
  ecouteursPoses = true;
  S.wallet.on?.("accountsChanged", (comptes) => {
    if (S.deconnecte) return;
    if (!comptes || comptes.length === 0) return deconnecter(false);
    initialiser().catch(console.error);
  });
  S.wallet.on?.("chainChanged", () => { if (!S.deconnecte) window.location.reload(); });
}

// Mémorise qu'on s'est déconnecté : pas de reconnexion automatique au rechargement.
const CLE_DECO = "copro-deconnecte";
function marquerDeconnecte(oui) {
  try { if (oui) localStorage.setItem(CLE_DECO, "1"); else localStorage.removeItem(CLE_DECO); } catch (_) { /* navigation privée */ }
}
function estMarqueDeconnecte() {
  try { return localStorage.getItem(CLE_DECO) === "1"; } catch (_) { return false; }
}

// ---------------------------------------------------------------------------
// Connexion / déconnexion
// ---------------------------------------------------------------------------
async function deconnecter(revoquer = true) {
  const wallet = S.wallet;
  S.deconnecte = true;
  marquerDeconnecte(true);
  // Demande au wallet d'oublier l'autorisation (supporté par MetaMask, pas par tous les wallets).
  if (revoquer && wallet) {
    try { await wallet.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }); } catch (_) { /* non supporté */ }
  }
  Object.assign(S, { wallet: null, provider: null, signer: null, compte: null, chainId: null, ag: null, token: null, estSyndic: false, estCopro: false });
  $("reseau").innerHTML = "<i></i>Non connecté";
  $("reseau").className = "net-pill";
  $("btnConnexion").textContent = "Connecter Trust Wallet";
  $("btnConnexion").classList.add("btn-primary");
  $("btnDeconnexion").classList.add("hidden");
  ["app", "deploiement", "blocTelechargement"].forEach((id) => $(id).classList.add("hidden"));
  alerte(null);
  $("accueil").classList.remove("hidden");
  toast("Déconnecté. Pour changer de compte, choisissez-le dans Trust Wallet puis reconnectez-vous.", "", 6000);
}

async function connecter() {
  if (S.compte) return; // déjà connecté : le bouton affiche l'adresse
  S.deconnecte = false;
  marquerDeconnecte(false);
  const w = trouverWallet();
  if (!w) {
    alerte("Trust Wallet n'est pas détecté. <a href='https://trustwallet.com/fr/browser-extension' target='_blank' rel='noopener'>Installer l'extension Trust Wallet</a> puis rechargez la page.");
    return;
  }
  S.wallet = w.eip1193;
  S.nomWallet = w.nom;
  try {
    await S.wallet.request({ method: "eth_requestAccounts" });
  } catch (e) {
    toast(`Connexion refusée : ${esc(messageErreur(e))}`, "erreur");
    return;
  }
  poserEcouteurs();
  await initialiser();
}

async function basculerSepolia() {
  const sepolia = RESEAUX[11155111];
  try {
    await S.wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: sepolia.hex }] });
  } catch (e) {
    // 4902 = réseau inconnu du wallet : on le lui ajoute
    if (e?.code === 4902 || e?.data?.originalError?.code === 4902) {
      try {
        await S.wallet.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: sepolia.hex,
            chainName: "Sepolia",
            nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
            blockExplorerUrls: [sepolia.explorer],
          }],
        });
        return;
      } catch (e2) { e = e2; }
    }
    toast(`Impossible de changer de réseau : ${esc(messageErreur(e))}. Dans Trust Wallet : Paramètres → Paramètres du développeur → activer les réseaux de test, puis choisir Sepolia.`, "erreur", 12000);
  }
}
window.basculerSepolia = basculerSepolia;

async function initialiser() {
  S.provider = new ethers.BrowserProvider(S.wallet);
  const net = await S.provider.getNetwork();
  S.chainId = Number(net.chainId);
  const reseau = RESEAUX[S.chainId];

  if (!reseau) {
    $("reseau").innerHTML = `<i></i>Réseau non autorisé`;
    $("reseau").className = "net-pill ko";
    $("app").classList.add("hidden");
    $("accueil").classList.remove("hidden");
    alerte(`Réseau non autorisé (chainId ${S.chainId}). Cette application ne fonctionne que sur le testnet Sepolia.
      <button class="btn btn-sm btn-primary" onclick="basculerSepolia()">Basculer sur Sepolia</button>`);
    return;
  }

  // ABI + bytecode compilés (npm run export:front)
  if (!S.artefacts) {
    const r = await fetch("contracts.json", { cache: "no-store" });
    if (!r.ok) {
      alerte("frontend/contracts.json introuvable : lancez <code>npm run export:front</code>.");
      return;
    }
    S.artefacts = await r.json();
    S.iface = new ethers.Interface([
      ...S.artefacts.abiAssembleeGenerale,
      ...S.artefacts.abiCoproToken.filter((f) => f.type === "error"),
    ]);
  }

  S.signer = await S.provider.getSigner();
  S.compte = await S.signer.getAddress();
  $("reseau").innerHTML = `<i></i>${reseau.label}`;
  $("reseau").className = "net-pill ok";
  $("btnConnexion").innerHTML = `<span class="mono">${court(S.compte)}</span>`;
  $("btnConnexion").classList.remove("btn-primary");
  $("btnDeconnexion").classList.remove("hidden");
  alerte(null);
  $("accueil").classList.add("hidden");

  const adresse = await trouverAdresseContrat(reseau);
  if (!adresse) return afficherDeploiement(reseau);
  await chargerContrat(adresse, reseau);
}

// ---------------------------------------------------------------------------
// Adresse du contrat : lien ?ag=0x…  >  mémoire du navigateur  >  deployments/<reseau>.json
// ---------------------------------------------------------------------------
const cleStockage = (chainId) => `ag-copro-${chainId}`;
function memoriser(chainId, adresse) {
  try { localStorage.setItem(cleStockage(chainId), adresse); } catch (_) { /* navigation privée */ }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Le nœud RPC du wallet peut avoir quelques blocs de retard : juste après un déploiement,
 * un appel au nouveau contrat renvoie "0x" (ethers : BAD_DATA « could not decode result data »).
 * On réessaie donc les lectures pendant ~30 s avant d'abandonner.
 */
async function avecReessais(fn, essais = 12, delai = 2500) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const retard = e?.code === "BAD_DATA" || e?.code === "CALL_EXCEPTION" && !e?.revert;
      if (!retard || i >= essais) throw e;
      await pause(delai);
    }
  }
}

async function aDuCode(adresse, essais = 1) {
  for (let i = 1; i <= essais; i++) {
    try { if ((await S.provider.getCode(adresse)) !== "0x") return true; } catch (_) { /* réessai */ }
    if (i < essais) await pause(2500);
  }
  return false;
}

/** Le jeton est le 1er contrat créé par l'AG (nonce 1) : son adresse se calcule sans appel réseau. */
const adresseJeton = (adresseAG) => ethers.getCreateAddress({ from: adresseAG, nonce: 1 });

async function trouverAdresseContrat(reseau) {
  // [adresse, nombre d'essais] : on n'attend le nœud (déploiement récent) que pour un lien ou un contrat mémorisé.
  const candidats = [];
  const param = new URLSearchParams(location.search).get("ag");
  if (param) candidats.push([param, 6]);
  try { const m = localStorage.getItem(cleStockage(S.chainId)); if (m) candidats.push([m, 3]); } catch (_) { /* ignore */ }
  try {
    const r = await fetch(`deployments/${reseau.nom}.json`, { cache: "no-store" });
    if (r.ok) candidats.push([(await r.json()).assembleeGenerale, 1]);
  } catch (_) { /* pas de fichier */ }

  for (const [a, essais] of candidats) {
    if (!ethers.isAddress(a)) continue;
    if (essais > 1) toast("Chargement de la copropriété…", "", 0);
    const trouve = await aDuCode(a, essais);
    $("toast").classList.add("hidden");
    if (trouve) return ethers.getAddress(a);
  }
  return null;
}

function ecrireLien(adresse) {
  const lien = `${location.origin}${location.pathname}?ag=${adresse}`;
  if (new URLSearchParams(location.search).get("ag") !== adresse) history.replaceState(null, "", lien);
  return lien;
}

async function chargerContrat(adresse, reseau) {
  memoriser(S.chainId, adresse);
  const lien = ecrireLien(adresse);
  S.ag = new ethers.Contract(adresse, S.artefacts.abiAssembleeGenerale, S.signer);
  const adresseToken = adresseJeton(adresse);
  S.token = new ethers.Contract(adresseToken, S.artefacts.abiCoproToken, S.signer);

  $("deploiement").classList.add("hidden");
  $("app").classList.remove("hidden");
  const ex = reseau.explorer;
  $("lienAG").textContent = adresse;
  $("lienToken").textContent = adresseToken;
  $("lienAG").href = ex ? `${ex}/address/${adresse}` : "#";
  $("lienToken").href = ex ? `${ex}/token/${adresseToken}` : "#";
  $("lienPartage").value = lien;

  try {
    await avecReessais(rafraichir);
  } catch (e) {
    console.error(e);
    toast(`Le contrat ne répond pas encore (${esc(messageErreur(e))}). Réessayez « Actualiser » dans quelques secondes.`, "erreur", 12000);
  }
}

function afficherDeploiement(reseau) {
  S.ag = null;
  $("app").classList.add("hidden");
  $("deploiement").classList.remove("hidden");
  $("deploiementReseau").textContent = reseau.label;
  $("deploiementSyndic").textContent = S.compte;
}

/** Déploie AssembleeGenerale en faisant signer la transaction par Trust Wallet. */
async function deployerDepuisWallet(f) {
  const reseau = RESEAUX[S.chainId];
  const factory = new ethers.ContractFactory(
    S.artefacts.abiAssembleeGenerale, S.artefacts.bytecodeAssembleeGenerale, S.signer
  );
  try {
    toast("Déploiement : confirmez dans Trust Wallet…", "", 0);
    const contrat = await factory.deploy(
      S.compte,
      f.immatriculation.value.trim(),
      f.adresse.value.trim(),
      f.referenceAG.value.trim(),
      f.nomJeton.value.trim(),
      f.symbole.value.trim()
    );
    const tx = contrat.deploymentTransaction();
    toast(`Déploiement envoyé, en attente de minage… (${lienTx(tx.hash)})`, "", 0);
    const recu = await tx.wait();
    if (recu && recu.status === 0) throw new Error("la transaction de déploiement a échoué (revert)");
    const adresse = ethers.getAddress(recu?.contractAddress || (await contrat.getAddress()));
    // Mémorisé immédiatement : même si une lecture échoue ensuite, un rechargement retrouve le contrat.
    memoriser(S.chainId, adresse);
    ecrireLien(adresse);
    toast(`Copropriété déployée : ${court(adresse)} (${lienTx(tx.hash)}). Chargement…`, "succes", 12000);

    $("blocTelechargement").classList.remove("hidden");
    await chargerContrat(adresse, reseau);
  } catch (e) {
    console.error(e);
    toast(`Déploiement - échec : ${esc(messageErreur(e))}`, "erreur", 9000);
  }
}


// ---------------------------------------------------------------------------
// Lecture et rendu
// ---------------------------------------------------------------------------
async function rafraichir() {
  if (!S.ag) return;
  const [infos, total, owner, roleSyndic, roleCopro] = await Promise.all([
    S.ag.infos(), S.ag.totalTantiemes(), S.ag.owner(), S.ag.SYNDIC_ROLE(), S.ag.COPROPRIETAIRE_ROLE(),
  ]);
  const [estSyndic, estCopro, tantiemes, lot, solde, eth, symbole, copros, nbRes, mandataire, mandants, verrouilles, allowance] = await Promise.all([
    S.ag.hasRole(roleSyndic, S.compte),
    S.ag.hasRole(roleCopro, S.compte),
    S.ag.tantiemesDe(S.compte),
    S.ag.lotDe(S.compte),
    S.token.balanceOf(S.compte),
    S.provider.getBalance(S.compte),
    S.token.symbol(),
    S.ag.listeCoproprietaires(),
    S.ag.nombreResolutions(),
    S.ag.mandataireDe(S.compte),
    S.ag.mandantsDe(S.compte),
    S.ag.jetonsVerrouilles(),
    S.token.allowance(S.compte, S.ag.target),
  ]);
  // Annuaire adresse -> lot / tantièmes, pour afficher des noms lisibles partout
  S.lots = {};
  copros[0].forEach((a, i) => { S.lots[a.toLowerCase()] = { lot: copros[2][i], t: copros[1][i] }; });
  const soldesMandants = await Promise.all(mandants.map((m) => S.token.balanceOf(m)));
  S.mandants = mandants.map((m, i) => ({ adresse: m, solde: soldesMandants[i] }));
  Object.assign(S, { estSyndic, estCopro, owner, total, symbole, solde, mandataire, allowance, tantiemes });

  $("infoImmat").textContent = infos.immatriculation;
  $("infoAdresse").textContent = infos.adresse;
  $("infoRefAG").textContent = infos.referenceAG;
  $("infoTotal").textContent = `${total} ${symbole}`;
  $("infoNb").textContent = copros[0].length;
  $("infoSyndic").textContent = court(owner);
  $("infoSyndic").title = owner;

  $("moiAdresse").textContent = S.compte;
  const roles = [];
  if (owner.toLowerCase() === S.compte.toLowerCase()) roles.push("Syndic (owner)");
  else if (estSyndic) roles.push("Syndic");
  if (estCopro) roles.push("Copropriétaire");
  $("moiRole").innerHTML = roles.length ? roles.map((r) => `<span class="badge ok">${r}</span>`).join(" ") : `<span class="badge">Visiteur (non whitelisté)</span>`;
  $("moiLot").textContent = lot || "-";
  $("moiTantiemes").textContent = estCopro ? `${tantiemes} / ${total} (${total > 0n ? ((Number(tantiemes) * 100) / Number(total)).toFixed(1) : 0} %)` : "-";
  $("moiSolde").innerHTML = estCopro
    ? (solde === tantiemes ? `${solde} ${symbole}` : `${solde} ${symbole} <span class="badge warn">${tantiemes - solde} déposés en vote</span>`)
    : "-";
  $("moiEth").textContent = `${Number(ethers.formatEther(eth)).toFixed(4)} ETH`;

  renderJetons(total, verrouilles, symbole);
  renderMandats();

  $("espaceSyndic").classList.toggle("hidden", !estSyndic);
  if (estSyndic) {
    const f = $("formInfos");
    if (!f.dataset.rempli) {
      f.immatriculation.value = infos.immatriculation;
      f.adresse.value = infos.adresse;
      f.referenceAG.value = infos.referenceAG;
      f.dataset.rempli = "1";
    }
  }

  renderCopros(copros, total);
  await renderResolutions(Number(nbRes));
}

const nomDe = (a) => {
  const l = S.lots?.[a.toLowerCase()];
  return l ? `${esc(l.lot || "Lot")} <span class="mono fine" title="${a}">${court(a)}</span>` : `<span class="mono" title="${a}">${court(a)}</span>`;
};

/** Stock de jetons : émis, déposés sur le contrat (votes en cours), disponibles chez les copropriétaires. */
function renderJetons(total, verrouilles, symbole) {
  const t = Number(total), v = Number(verrouilles), d = t - v;
  const pc = (x) => (t ? ((x * 100) / t).toFixed(0) : 0);
  $("poolJetons").innerHTML = `
    <div class="pool-barre"><div style="width:${pc(v)}%"></div></div>
    <dl class="kv">
      <dt>Émis</dt><dd><b>${t}</b> ${symbole} <span class="fine">(= total des tantièmes)</span></dd>
      <dt>Déposés</dt><dd><b>${v}</b> ${symbole} <span class="fine">sur le contrat, ${pc(v)} %</span></dd>
      <dt>Disponibles</dt><dd><b>${d}</b> ${symbole} <span class="fine">chez les copropriétaires</span></dd>
    </dl>`;
}

/** Mandats : celui que j'ai donné, et ceux que je détiens. */
function renderMandats() {
  let html = "";
  if (S.estCopro) {
    if (S.mandataire !== ethers.ZeroAddress) {
      html += `<p class="mandat-ligne">Vous avez donné mandat à <span class="mono" title="${S.mandataire}">${court(S.mandataire)}</span>.
        Vous pouvez encore voter vous-même tant qu'il n'a pas voté.</p>
        <button class="btn btn-sm" data-revoquer="1">Révoquer le mandat</button>`;
    } else {
      html += `<form id="formMandat" class="form mandat-form">
        <label>Donner mandat à (copropriétaire ou toute autre personne)<input name="adresse" placeholder="0x…" required /></label>
        <button class="btn btn-sm">Donner mandat</button>
        <p class="fine">3 mandats au plus par mandataire, le syndic ne peut pas en recevoir. Vos jetons restent chez vous : votre mandataire vote, ils vont directement au contrat puis reviennent.</p>
      </form>`;
    }
  }
  if (S.mandants.length) {
    html += `<p class="mandat-ligne"><b>Vous représentez ${S.mandants.length} copropriétaire${S.mandants.length > 1 ? "s" : ""}</b> :</p>
      <ul class="mandants">${S.mandants.map((m) => `<li>${nomDe(m.adresse)} · ${m.solde} ${S.symbole}</li>`).join("")}</ul>`;
  }
  if (!html) html = `<p class="fine">Seuls les copropriétaires inscrits peuvent donner un mandat. Si l'un d'eux vous en donne un, vous pourrez voter en son nom ici.</p>`;
  $("panelMandats").innerHTML = html;
}

function renderCopros([comptes, tantiemes, lots], total) {
  $("thActions").textContent = S.estSyndic ? "Actions" : "";
  const tbody = $("tableCopros");
  if (!comptes.length) {
    tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state">Aucun copropriétaire inscrit.${S.estSyndic ? "<br>Inscrivez-les depuis l'espace syndic ci-dessous." : ""}</div></td></tr>`;
    return;
  }
  tbody.innerHTML = comptes.map((a, i) => {
    const pct = total > 0n ? ((Number(tantiemes[i]) * 100) / Number(total)) : 0;
    const moi = a.toLowerCase() === S.compte.toLowerCase() ? " <span class='badge encours'>vous</span>" : "";
    const actions = S.estSyndic
      ? `<button class="btn btn-sm btn-danger" data-retirer="${a}">Radier</button>`
      : "";
    return `<tr>
      <td><span class="mono" title="${a}">${court(a)}</span>${moi}</td>
      <td>${esc(lots[i])}</td>
      <td class="num">${tantiemes[i]}</td>
      <td class="num"><span class="quote"><i style="--w:${pct.toFixed(1)}%"></i>${pct.toFixed(1)} %</span></td>
      <td class="num">${actions}</td></tr>`;
  }).join("");
}

async function renderResolutions(n) {
  const conteneur = $("listeResolutions");
  $("statResolutions").textContent = n;
  if (n === 0) {
    $("statOuvertes").textContent = 0;
    conteneur.innerHTML = `<div class="empty-state">Aucune résolution pour le moment.${S.estSyndic ? "<br>Ouvrez le premier vote depuis l'espace syndic." : ""}</div>`;
    return;
  }
  // conserve les procès-verbaux dépliés d'un rafraîchissement à l'autre
  const ouverts = new Set();
  const ids = [...Array(n).keys()].reverse();
  const donnees = await Promise.all(ids.map(async (id) => {
    const [r, monVote, votants] = await Promise.all([S.ag.resolution(id), S.ag.voteDe(id, S.compte), S.ag.votants(id)]);
    const termine = r.statut !== 0n ? await S.ag.restitutionTerminee(id) : false;
    const votes = await Promise.all(votants.map((v) => S.ag.voteDe(id, v)));
    const votesMandants = await Promise.all(S.mandants.map((m) => S.ag.voteDe(id, m.adresse)));
    return { id, r, monVote, votants, votes, termine, votesMandants };
  }));
  $("statOuvertes").textContent = donnees.filter((d) => d.r.statut === 0n).length;
  conteneur.innerHTML = donnees.map((d) => renderResolution(d, ouverts.has(String(d.id)))).join("");
}

function renderResolution({ id, r, monVote, votants, votes, termine, votesMandants }, pvOuvert) {
  const st = STATUTS[Number(r.statut)];
  const pour = Number(r.pour), contre = Number(r.contre), abst = Number(r.abstention);
  const total = Number(S.total) || 1;
  const pct = (x) => ((x * 100) / total).toFixed(1);
  const enCours = r.statut === 0n;
  const expiree = r.dateLimite !== 0n && Date.now() / 1000 > Number(r.dateLimite);
  const date = (t) => new Date(Number(t) * 1000).toLocaleString("fr-FR");

  let actions = "";
  if (enCours && S.estCopro) {
    if (monVote.choix !== 0n) {
      actions += `<span class="badge ok">${monVote.parMandat ? "Votre mandataire a voté" : "Vous avez voté"} : ${CHOIX[Number(monVote.choix)]} (${monVote.poids} ${S.symbole})</span>`;
    } else if (expiree) {
      actions += `<span class="badge warn">Date limite dépassée</span>`;
    } else if (S.solde === 0n) {
      actions += `<span class="badge warn">Jetons engagés sur une autre résolution</span>`;
    } else {
      actions += `<button class="btn btn-vote pour" data-voter="${id}" data-choix="1"><i class="dot"></i>Pour</button>
        <button class="btn btn-vote contre" data-voter="${id}" data-choix="2"><i class="dot"></i>Contre</button>
        <button class="btn btn-vote abst" data-voter="${id}" data-choix="3"><i class="dot"></i>Abstention</button>
        <p class="fine">Votre vote pèse ${S.solde} ${S.symbole}. ${S.allowance >= S.solde ? "Une seule signature." : "Première fois : une autorisation du contrat à signer, puis le vote. Ensuite, une seule signature."}</p>`;
    }
  } else if (!enCours && monVote.choix !== 0n) {
    actions += `<span class="badge">Votre vote${monVote.parMandat ? " (par votre mandataire)" : ""} : ${CHOIX[Number(monVote.choix)]} · jetons ${monVote.restitue ? "restitués" : "en attente de restitution"}</span>`;
  }
  // Votes au nom des copropriétaires qui m'ont donné mandat
  if (enCours && !expiree) {
    S.mandants.forEach((m, i) => {
      const v = votesMandants[i];
      if (v.choix !== 0n) {
        actions += `<span class="badge">${S.lots[m.adresse.toLowerCase()]?.lot || court(m.adresse)} : ${CHOIX[Number(v.choix)]}${v.parMandat ? " (par vous)" : " (vote direct)"}</span>`;
      } else if (m.solde > 0n) {
        actions += `<div class="vote-mandat"><span class="fine">Au nom de ${nomDe(m.adresse)} · ${m.solde} ${S.symbole}</span>
          <button class="btn btn-sm" data-mandat="${m.adresse}" data-res="${id}" data-choix="1">Pour</button>
          <button class="btn btn-sm" data-mandat="${m.adresse}" data-res="${id}" data-choix="2">Contre</button>
          <button class="btn btn-sm" data-mandat="${m.adresse}" data-res="${id}" data-choix="3">Abstention</button></div>`;
      }
    });
  }
  if (enCours && S.estSyndic) actions += `<button class="btn btn-primary" data-cloturer="${id}">Clôturer & restituer les jetons</button>`;
  else if (enCours && expiree) actions += `<button class="btn" data-cloturer="${id}">Clôturer (date limite dépassée)</button>`;
  if (!enCours && !termine) actions += `<button class="btn" data-restituer="${id}">Terminer la restitution</button>`;

  const nbCopros = Object.keys(S.lots || {}).length;
  const exprimes = pour + contre + abst;
  const coul = { 1: "p", 2: "c", 3: "a" };
  const pv = votants.length
    ? `<div class="table-wrap"><table class="table"><thead><tr><th>Votant</th><th>Choix</th><th class="num">Tantièmes</th><th>Jetons</th></tr></thead><tbody>
        ${votants.map((v, i) => `<tr><td>${nomDe(v)}${votes[i].parMandat ? ' <span class="badge">par mandat</span>' : ""}</td><td><i class="sq ${coul[Number(votes[i].choix)]}"></i> ${CHOIX[Number(votes[i].choix)]}</td><td class="num">${votes[i].poids}</td><td>${votes[i].restitue ? "restitués" : "déposés"}</td></tr>`).join("")}
      </tbody></table></div>`
    : `<p class="vide">Aucun vote pour le moment.</p>`;
  const participation = `<div class="participation"><b>${r.nbVotants}</b> votant${r.nbVotants > 1n ? "s" : ""} sur <b>${nbCopros}</b> copropriétaires · <b>${exprimes}</b> tantièmes déposés sur <b>${total}</b> (${pct(exprimes)} %)</div>`;

  return `<article class="resolution st-${st.css}">
    <div class="tete">
      <div><span class="num-res">Résolution n° ${Number(id) + 1}${r.secondVote ? ` · second vote de la n° ${Number(r.origine) + 1}` : ""}</span><h3>${esc(r.titre)}</h3></div>
      <span class="badge ${st.css}">${st.label}</span>
    </div>
    ${r.description ? `<p>${esc(r.description)}</p>` : ""}
    <div class="meta">
      <span>${MAJORITES[Number(r.majorite)]}</span>
      <span>Ouverte le ${date(r.dateCreation)}</span>
      ${r.dateLimite !== 0n ? `<span>Clôture prévue le ${date(r.dateLimite)}</span>` : ""}
      <span>${r.nbVotants} votant${r.nbVotants > 1n ? "s" : ""}</span>
    </div>
    <div class="barre"><div class="p" style="width:${pct(pour)}%"></div><div class="c" style="width:${pct(contre)}%"></div><div class="a" style="width:${pct(abst)}%"></div></div>
    <div class="chiffres">
      <span><b class="p">Pour</b><strong>${pour}</strong>${pct(pour)} %</span>
      <span><b class="c">Contre</b><strong>${contre}</strong>${pct(contre)} %</span>
      <span><b class="a">Abstention</b><strong>${abst}</strong>${pct(abst)} %</span>
      <span><b>Non exprimés</b><strong>${total - pour - contre - abst}</strong>${pct(total - pour - contre - abst)} %</span>
    </div>
    ${r.secondVote ? `<p class="second-vote">Second vote ouvert automatiquement : la résolution n° ${Number(r.origine) + 1} a été rejetée mais a obtenu au moins 1/3 des tantièmes (${Number(r.majorite) === 0 ? "art. 25-1" : "art. 26-1"}).</p>` : ""}
    ${participation}
    <div class="actions">${actions}</div>
    <div class="votants"><div class="lab-votants">Votants</div>${pv}</div>
  </article>`;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
/** Autorise une fois pour toutes le contrat d'AG à déposer mes jetons (il ne peut les envoyer qu'à lui-même). */
async function autoriserContrat(libelle) {
  const ag = S.ag.target;
  const allowance = await S.token.allowance(S.compte, ag);
  const tantiemes = await S.ag.tantiemesDe(S.compte);
  if (allowance >= tantiemes) return true;
  return envoyer(libelle, () => S.token.approve(ag, ethers.MaxUint256));
}

async function voter(id, choix) {
  if (!(await autoriserContrat("Autorisation du contrat (une seule fois)"))) return;
  await envoyer(`Vote « ${CHOIX[choix]} » sur la résolution n° ${id + 1}`, () => S.ag.voter(id, choix));
}

async function voterParMandat(id, mandant, choix) {
  await envoyer(`Vote « ${CHOIX[choix]} » par mandat sur la résolution n° ${id + 1}`, () => S.ag.voterParMandat(id, mandant, choix));
}

async function donnerMandat(adresse) {
  if (!ethers.isAddress(adresse)) return toast("Adresse invalide.", "erreur");
  const ok = await envoyer("Don du mandat", () => S.ag.donnerMandat(ethers.getAddress(adresse)));
  if (ok) await autoriserContrat("Autorisation du contrat, pour que votre mandataire puisse déposer vos jetons");
}

document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  if (b.dataset.voter) return voter(Number(b.dataset.voter), Number(b.dataset.choix));
  if (b.dataset.mandat) return voterParMandat(Number(b.dataset.res), b.dataset.mandat, Number(b.dataset.choix));
  if (b.dataset.revoquer) {
    if (!confirm("Révoquer votre mandat ? Vous voterez de nouveau vous-même.")) return;
    return envoyer("Révocation du mandat", () => S.ag.revoquerMandat());
  }
  if (b.dataset.cloturer) {
    if (!confirm("Clôturer la résolution ? Le résultat sera définitif et les jetons restitués.")) return;
    return envoyer(`Clôture de la résolution #${b.dataset.cloturer}`, () => S.ag.cloturerResolution(b.dataset.cloturer));
  }
  if (b.dataset.restituer) return envoyer("Restitution des jetons", () => S.ag.restituerJetons(b.dataset.restituer, 150));
  if (b.dataset.retirer) {
    if (!confirm(`Radier ${b.dataset.retirer} ? Ses tantièmes seront détruits.`)) return;
    return envoyer("Radiation du copropriétaire", () => S.ag.retirerCoproprietaire(b.dataset.retirer));
  }
});

document.addEventListener("submit", (ev) => {
  if (ev.target.id !== "formMandat") return;
  ev.preventDefault();
  donnerMandat(ev.target.adresse.value.trim());
});

$("formResolution").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const date = f.dateLimite.value ? Math.floor(new Date(f.dateLimite.value).getTime() / 1000) : 0;
  const ok = await envoyer("Création de la résolution", () =>
    S.ag.creerResolution(f.titre.value.trim(), f.description.value.trim(), Number(f.majorite.value), date));
  if (ok) f.reset();
});

$("formCopro").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const adr = f.adresse.value.trim();
  if (!ethers.isAddress(adr)) return toast("Adresse Ethereum invalide.", "erreur");
  const ok = await envoyer("Inscription du copropriétaire", () =>
    S.ag.ajouterCoproprietaire(ethers.getAddress(adr), BigInt(f.tantiemes.value), f.lot.value.trim()));
  if (ok) f.reset();
});

$("formInfos").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  await envoyer("Mise à jour des infos", () =>
    S.ag.modifierInfos(f.immatriculation.value.trim(), f.adresse.value.trim(), f.referenceAG.value.trim()));
});

$("formOwnership").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const adr = ev.target.adresse.value.trim();
  if (!ethers.isAddress(adr)) return toast("Adresse Ethereum invalide.", "erreur");
  if (!confirm(`Transférer la propriété du contrat à ${adr} ? Vous perdrez vos droits de syndic.`)) return;
  if (await envoyer("Passage de relais au nouveau syndic", () => S.ag.transferOwnership(ethers.getAddress(adr)))) ev.target.reset();
});

$("formDeploiement").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const b = ev.target.querySelector("button");
  b.disabled = true;
  await deployerDepuisWallet(ev.target);
  b.disabled = false;
});

$("btnTelecharger").addEventListener("click", () => $("btnCopierLien").click());

$("btnCopierLien").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("lienPartage").value);
    toast("Lien copié : envoyez-le aux copropriétaires.", "succes");
  } catch (_) {
    $("lienPartage").select();
  }
});

$("btnNouvelleCopro").addEventListener("click", () => {
  if (!confirm("Créer une NOUVELLE copropriété (nouveau contrat) ? L'actuelle reste consultable via son lien.")) return;
  try { localStorage.removeItem(cleStockage(S.chainId)); } catch (_) { /* ignore */ }
  history.replaceState(null, "", location.pathname);
  afficherDeploiement(RESEAUX[S.chainId]);
});

$("btnConnexion").addEventListener("click", connecter);
$("btnDeconnexion").addEventListener("click", () => deconnecter(true));
$("btnRafraichir").addEventListener("click", () => rafraichir().catch((e) => toast(esc(messageErreur(e)), "erreur")));

// Reconnexion automatique si le site est déjà autorisé dans le wallet
// (petit délai : les extensions s'annoncent via EIP-6963 après le chargement).
window.addEventListener("load", () => setTimeout(async () => {
  if (estMarqueDeconnecte()) return; // l'utilisateur s'est déconnecté : il doit recliquer sur « Connecter »
  const w = trouverWallet();
  if (!w) return;
  try {
    const comptes = await w.eip1193.request({ method: "eth_accounts" });
    if (comptes.length) {
      S.wallet = w.eip1193;
      S.nomWallet = w.nom;
      poserEcouteurs();
      await initialiser();
    }
  } catch (e) { console.error(e); }
}, 300));
