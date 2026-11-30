// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CoproWhitelist} from "./CoproWhitelist.sol";
import {CoproToken} from "./CoproToken.sol";

/// @title AssembleeGenerale - Moteur de vote et de restitution des jetons
/// @notice Contrat principal d'une copropriété : registre (hérité de CoproWhitelist),
///         jeton ERC-20 de tantièmes (déployé dans le constructeur) et résolutions d'AG.
///
///  Cycle de vie d'une résolution :
///    1. Le syndic crée la résolution (statut EnCours).
///    2. Chaque copropriétaire `approve` le contrat puis appelle `voter` : la TOTALITÉ de ses
///       tantièmes est déposée (transferFrom) sur le contrat et comptabilisée Pour/Contre/Abstention.
///    3. Le syndic clôture : le résultat est figé (Approuvee / Rejetee / Cloturee) selon la règle
///       de majorité choisie, puis les jetons sont renvoyés à leurs propriétaires.
contract AssembleeGenerale is CoproWhitelist, ReentrancyGuard {
    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------
    enum Choix { Aucun, Pour, Contre, Abstention }

    /// @dev Cloturee = résolution close sans décision (aucun suffrage exprimé).
    enum Statut { EnCours, Approuvee, Rejetee, Cloturee }

    /// @notice Règles de majorité de la loi du 10 juillet 1965.
    ///  - Article24 : majorité des voix exprimées (Pour > Contre, abstentions exclues)
    ///  - Article25 : majorité absolue des tantièmes de TOUS les copropriétaires (Pour > 50 %)
    ///  - Article26 : double majorité (majorité en nombre des copropriétaires ET Pour >= 2/3 des tantièmes)
    enum Majorite { Article24, Article25, Article26 }

    struct InfosCopropriete {
        string immatriculation; // n° au registre national des copropriétés
        string adresse;         // adresse du bien
        string referenceAG;     // ex: "AGO-2026-01"
    }

    /// @dev Données « chaudes » packées sur 3 slots ; les textes sont à part.
    struct Resolution {
        // slot 0
        uint128 pour;
        uint128 contre;
        // slot 1
        uint128 abstention;
        uint64 dateCreation;
        uint64 dateLimite; // 0 = pas de date limite
        // slot 2
        uint32 nbVotants;
        uint32 nbVotantsPour;
        uint32 curseurRestitution; // nb de votants déjà remboursés
        Majorite majorite;
        Statut statut;
        bool existe;
        // textes
        string titre;
        string description;
    }

    /// @dev 1 slot par votant et par résolution (conservé pour le procès-verbal).
    struct Depot {
        uint128 poids;
        Choix choix;
        bool restitue;
    }

    // ---------------------------------------------------------------------
    // Stockage
    // ---------------------------------------------------------------------
    /// @notice Nombre max de remboursements effectués dans la transaction de clôture.
    ///         Au-delà, n'importe qui peut finir la restitution avec `restituerJetons`.
    uint256 public constant LOT_RESTITUTION = 150;

    CoproToken public immutable token;
    InfosCopropriete public infos;

    Resolution[] private _resolutions;
    mapping(uint256 => address[]) private _votants;
    mapping(uint256 => mapping(address => Depot)) private _depots;

    /// @notice Nombre de résolutions ouvertes (le registre est figé tant qu'il est > 0).
    uint256 public resolutionsOuvertes;
    /// @notice Jetons actuellement déposés sur le contrat et pas encore restitués.
    uint256 public jetonsVerrouilles;

    // ---------------------------------------------------------------------
    // Événements & erreurs
    // ---------------------------------------------------------------------
    event InfosCoproprieteModifiees(string immatriculation, string adresse, string referenceAG);
    event ResolutionCreee(uint256 indexed id, string titre, Majorite majorite, uint64 dateLimite);
    event VoteEnregistre(uint256 indexed id, address indexed votant, Choix choix, uint256 poids);
    event ResolutionCloturee(uint256 indexed id, Statut statut, uint256 pour, uint256 contre, uint256 abstention);
    event JetonsRestitues(uint256 indexed id, address indexed votant, uint256 poids);

    error AG__ResolutionInconnue(uint256 id);
    error AG__ResolutionNonOuverte(uint256 id);
    error AG__ResolutionNonCloturee(uint256 id);
    error AG__DateLimiteDepassee(uint256 id);
    error AG__DateLimiteInvalide();
    error AG__ChoixInvalide();
    error AG__DejaVote(uint256 id, address votant);
    error AG__AucunJetonDisponible(address votant);
    error AG__RestitutionTerminee(uint256 id);
    error AG__TitreVide();

    // ---------------------------------------------------------------------
    // Constructeur
    // ---------------------------------------------------------------------
    /// @param syndic         Adresse du syndic (owner + SYNDIC_ROLE + DEFAULT_ADMIN_ROLE)
    /// @param immatriculation N° d'immatriculation au registre des copropriétés
    /// @param adresse        Adresse du bien
    /// @param referenceAG    Référence de l'assemblée générale
    /// @param nomJeton       Nom du jeton ERC-20 (ex: "Tantiemes Residence Les Tilleuls")
    /// @param symboleJeton   Symbole du jeton (ex: "TLT")
    constructor(
        address syndic,
        string memory immatriculation,
        string memory adresse,
        string memory referenceAG,
        string memory nomJeton,
        string memory symboleJeton
    ) CoproWhitelist(syndic) {
        infos = InfosCopropriete(immatriculation, adresse, referenceAG);
        token = new CoproToken(nomJeton, symboleJeton);
        emit InfosCoproprieteModifiees(immatriculation, adresse, referenceAG);
    }

    // ---------------------------------------------------------------------
    // Administration (SYNDIC_ROLE)
    // ---------------------------------------------------------------------

    /// @notice Met à jour la référence de l'AG (nouvelle assemblée) ou les infos du bien.
    function modifierInfos(string calldata immatriculation, string calldata adresse, string calldata referenceAG)
        external
        onlyRole(SYNDIC_ROLE)
    {
        infos = InfosCopropriete(immatriculation, adresse, referenceAG);
        emit InfosCoproprieteModifiees(immatriculation, adresse, referenceAG);
    }

    /// @notice Ouvre une nouvelle résolution au vote.
    /// @param dateLimite timestamp UNIX de fin de vote (0 = pas de limite, clôture manuelle).
    function creerResolution(
        string calldata titre,
        string calldata description,
        Majorite majorite,
        uint64 dateLimite
    ) external onlyRole(SYNDIC_ROLE) returns (uint256 id) {
        if (bytes(titre).length == 0) revert AG__TitreVide();
        if (dateLimite != 0 && dateLimite <= block.timestamp) revert AG__DateLimiteInvalide();

        id = _resolutions.length;
        Resolution storage r = _resolutions.push();
        r.dateCreation = uint64(block.timestamp);
        r.dateLimite = dateLimite;
        r.majorite = majorite;
        r.statut = Statut.EnCours;
        r.existe = true;
        r.titre = titre;
        r.description = description;
        unchecked { ++resolutionsOuvertes; }

        emit ResolutionCreee(id, titre, majorite, dateLimite);
    }

    /// @notice Clôture la résolution, fige le résultat du PV et restitue les jetons
    ///         (jusqu'à LOT_RESTITUTION votants dans cette transaction).
    function cloturerResolution(uint256 id) external onlyRole(SYNDIC_ROLE) nonReentrant {
        Resolution storage r = _resolution(id);
        if (r.statut != Statut.EnCours) revert AG__ResolutionNonOuverte(id);

        r.statut = _calculerResultat(r);
        unchecked { --resolutionsOuvertes; }
        emit ResolutionCloturee(id, r.statut, r.pour, r.contre, r.abstention);

        _restituer(id, r, LOT_RESTITUTION);
    }

    /// @notice Termine la restitution d'une résolution close (cas des très grandes copropriétés).
    /// @dev Sans restriction de rôle : l'appel ne peut que renvoyer les jetons à leurs propriétaires.
    function restituerJetons(uint256 id, uint256 tailleLot) external nonReentrant {
        Resolution storage r = _resolution(id);
        if (r.statut == Statut.EnCours) revert AG__ResolutionNonCloturee(id);
        if (r.curseurRestitution >= r.nbVotants) revert AG__RestitutionTerminee(id);
        _restituer(id, r, tailleLot);
    }

    // ---------------------------------------------------------------------
    // Vote (COPROPRIETAIRE_ROLE)
    // ---------------------------------------------------------------------

    /// @notice Vote sur une résolution en déposant la totalité de ses tantièmes.
    /// @dev Pré-requis : `token.approve(address(this), tantiemes)` (ERC-20 standard).
    function voter(uint256 id, Choix choix) external onlyRole(COPROPRIETAIRE_ROLE) nonReentrant {
        Resolution storage r = _resolution(id);
        if (r.statut != Statut.EnCours) revert AG__ResolutionNonOuverte(id);
        if (r.dateLimite != 0 && block.timestamp > r.dateLimite) revert AG__DateLimiteDepassee(id);
        if (choix == Choix.Aucun) revert AG__ChoixInvalide();

        Depot storage d = _depots[id][msg.sender];
        if (d.choix != Choix.Aucun) revert AG__DejaVote(id, msg.sender);

        uint256 poids = token.balanceOf(msg.sender);
        // 0 si ses jetons sont déjà engagés sur une autre résolution non clôturée.
        if (poids == 0) revert AG__AucunJetonDisponible(msg.sender);

        // Effets (Checks-Effects-Interactions)
        d.poids = uint128(poids);
        d.choix = choix;
        _votants[id].push(msg.sender);
        unchecked {
            // Pas de dépassement possible : la somme est bornée par totalSupply (uint128 de tantièmes).
            ++r.nbVotants;
            if (choix == Choix.Pour) {
                r.pour += uint128(poids);
                ++r.nbVotantsPour;
            } else if (choix == Choix.Contre) {
                r.contre += uint128(poids);
            } else {
                r.abstention += uint128(poids);
            }
            jetonsVerrouilles += poids;
        }

        // Interaction : dépôt temporaire des jetons sur le contrat.
        token.transferFrom(msg.sender, address(this), poids);
        emit VoteEnregistre(id, msg.sender, choix, poids);
    }

    // ---------------------------------------------------------------------
    // Lecture
    // ---------------------------------------------------------------------

    function nombreResolutions() external view returns (uint256) {
        return _resolutions.length;
    }

    function resolution(uint256 id) external view returns (Resolution memory) {
        return _resolution(id);
    }

    function votants(uint256 id) external view returns (address[] memory) {
        _resolution(id);
        return _votants[id];
    }

    function voteDe(uint256 id, address votant) external view returns (Depot memory) {
        _resolution(id);
        return _depots[id][votant];
    }

    /// @notice true si tous les jetons de la résolution ont été restitués.
    function restitutionTerminee(uint256 id) external view returns (bool) {
        Resolution storage r = _resolution(id);
        return r.statut != Statut.EnCours && r.curseurRestitution >= r.nbVotants;
    }

    // ---------------------------------------------------------------------
    // Interne
    // ---------------------------------------------------------------------

    function _resolution(uint256 id) internal view returns (Resolution storage r) {
        if (id >= _resolutions.length) revert AG__ResolutionInconnue(id);
        r = _resolutions[id];
    }

    function _calculerResultat(Resolution storage r) internal view returns (Statut) {
        uint256 pour = r.pour;
        uint256 contre = r.contre;
        if (pour + contre == 0) return Statut.Cloturee; // aucun suffrage exprimé

        if (r.majorite == Majorite.Article24) {
            return pour > contre ? Statut.Approuvee : Statut.Rejetee;
        }
        if (r.majorite == Majorite.Article25) {
            return pour * 2 > totalTantiemes ? Statut.Approuvee : Statut.Rejetee;
        }
        // Article 26 : majorité des membres ET au moins 2/3 des tantièmes.
        bool majoriteMembres = uint256(r.nbVotantsPour) * 2 > nombreCoproprietaires();
        bool deuxTiers = pour * 3 >= totalTantiemes * 2;
        return (majoriteMembres && deuxTiers) ? Statut.Approuvee : Statut.Rejetee;
    }

    /// @dev Restitution par lots avec curseur : chaque votant est remboursé exactement une fois,
    ///      sans boucle sur toute la whitelist (seulement sur les votants de la résolution).
    function _restituer(uint256 id, Resolution storage r, uint256 tailleLot) internal {
        uint256 debut = r.curseurRestitution;
        uint256 fin = debut + tailleLot;
        if (fin > r.nbVotants) fin = r.nbVotants;
        if (debut >= fin) return;

        address[] storage liste = _votants[id];
        mapping(address => Depot) storage depots = _depots[id];
        uint256 total;

        // Le curseur avance AVANT tout transfert : un éventuel ré-appel ne peut pas
        // rembourser deux fois le même votant (en plus du verrou nonReentrant).
        r.curseurRestitution = uint32(fin);
        for (uint256 i = debut; i < fin; ++i) {
            address votant = liste[i];
            Depot storage d = depots[votant];
            uint256 poids = d.poids;
            d.restitue = true;
            total += poids;
            token.transfer(votant, poids);
            emit JetonsRestitues(id, votant, poids);
        }
        jetonsVerrouilles -= total;
    }

    // ---- Hooks du registre (CoproWhitelist) ----

    function _mintTantiemes(address to, uint256 montant) internal override {
        token.mint(to, montant);
    }

    function _burnTantiemes(address from, uint256 montant) internal override {
        token.burn(from, montant);
    }

    function _deplacerTantiemes(address from, address to, uint256 montant) internal override {
        token.transfertAdministratif(from, to, montant);
    }

    /// @dev Registre figé si une résolution est ouverte OU si des jetons restent à restituer.
    function _voteEnCours() internal view override returns (bool) {
        return resolutionsOuvertes != 0 || jetonsVerrouilles != 0;
    }
}
