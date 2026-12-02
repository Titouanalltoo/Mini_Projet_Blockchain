// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ICoproWhitelist} from "./interfaces/ICoproWhitelist.sol";

/// @title CoproWhitelist - Registre des copropriétaires (liste blanche + rôles)
/// @notice Associe chaque adresse autorisée à son nombre de tantièmes et gère les rôles.
/// @dev Contrat abstrait : les mouvements de jetons sont délégués au contrat final
///      (AssembleeGenerale) via des hooks internes, ce qui sépare clairement
///      « registre » et « gestion du jeton ».
///
///      Ownable et AccessControl sont synchronisés : le propriétaire (syndic en titre)
///      détient toujours DEFAULT_ADMIN_ROLE + SYNDIC_ROLE. Un `transferOwnership`
///      (passage de relais entre syndics) déplace automatiquement ces rôles.
abstract contract CoproWhitelist is Ownable, AccessControl, ICoproWhitelist {
    bytes32 public constant SYNDIC_ROLE = keccak256("SYNDIC_ROLE");
    bytes32 public constant COPROPRIETAIRE_ROLE = keccak256("COPROPRIETAIRE_ROLE");

    /// @dev 1 slot : tantiemes (uint128) + index (uint120) + whitelisted (bool)
    struct Coproprietaire {
        uint128 tantiemes;
        uint120 index; // position + 1 dans `_listeCoproprietaires` (0 = absent)
        bool whitelisted;
        string lot; // ex: "Lot 12 - Appartement 3B"
    }

    mapping(address => Coproprietaire) private _coproprietaires;
    address[] private _listeCoproprietaires;

    /// @notice Somme des tantièmes attribués (= totalSupply du jeton).
    uint256 public totalTantiemes;

    event CoproprietaireAjoute(address indexed compte, uint256 tantiemes, string lot);
    event CoproprietaireRetire(address indexed compte, uint256 tantiemes);
    event TantiemesModifies(address indexed compte, uint256 ancien, uint256 nouveau);
    event TantiemesCedes(address indexed vendeur, address indexed acheteur, uint256 tantiemes);

    error Whitelist__AdresseInvalide();
    error Whitelist__DejaInscrit(address compte);
    error Whitelist__NonInscrit(address compte);
    error Whitelist__TantiemesInvalides();
    error Whitelist__VoteEnCours();
    error Whitelist__LongueursDifferentes();
    error Whitelist__RenonciationInterdite();

    /// @dev Le registre est figé tant qu'une résolution est ouverte : le total des tantièmes
    ///      servant au calcul des majorités (art. 25 / 26) ne peut pas bouger pendant un vote,
    ///      et aucun jeton n'est verrouillé dans le contrat au moment d'une modification.
    modifier registreModifiable() {
        if (_voteEnCours()) revert Whitelist__VoteEnCours();
        _;
    }

    constructor(address syndicInitial) Ownable(syndicInitial) {}

    // ---------------------------------------------------------------------
    // Hooks implémentés par le contrat final (gestion du jeton / état des votes)
    // ---------------------------------------------------------------------
    function _mintTantiemes(address to, uint256 montant) internal virtual;
    function _burnTantiemes(address from, uint256 montant) internal virtual;
    function _deplacerTantiemes(address from, address to, uint256 montant) internal virtual;
    function _voteEnCours() internal view virtual returns (bool);

    // ---------------------------------------------------------------------
    // Gestion de la liste blanche (SYNDIC_ROLE)
    // ---------------------------------------------------------------------

    /// @notice Inscrit un copropriétaire et lui émet exactement `tantiemes` jetons.
    function ajouterCoproprietaire(address compte, uint128 tantiemes, string calldata lot)
        public
        onlyRole(SYNDIC_ROLE)
        registreModifiable
    {
        if (compte == address(0) || compte == address(this)) revert Whitelist__AdresseInvalide();
        if (tantiemes == 0) revert Whitelist__TantiemesInvalides();
        Coproprietaire storage c = _coproprietaires[compte];
        if (c.whitelisted) revert Whitelist__DejaInscrit(compte);

        _listeCoproprietaires.push(compte);
        c.tantiemes = tantiemes;
        c.index = uint120(_listeCoproprietaires.length);
        c.whitelisted = true;
        c.lot = lot;
        totalTantiemes += tantiemes;

        _grantRole(COPROPRIETAIRE_ROLE, compte);
        _mintTantiemes(compte, tantiemes);
        emit CoproprietaireAjoute(compte, tantiemes, lot);
    }

    /// @notice Inscription groupée (économise le coût fixe de N transactions).
    function ajouterCoproprietaires(
        address[] calldata comptes,
        uint128[] calldata tantiemes,
        string[] calldata lots
    ) external {
        uint256 n = comptes.length;
        if (n != tantiemes.length || n != lots.length) revert Whitelist__LongueursDifferentes();
        for (uint256 i; i < n; ++i) {
            ajouterCoproprietaire(comptes[i], tantiemes[i], lots[i]);
        }
    }

    /// @notice Radie un copropriétaire : ses jetons sont détruits et son rôle révoqué.
    function retirerCoproprietaire(address compte) external onlyRole(SYNDIC_ROLE) registreModifiable {
        Coproprietaire storage c = _coproprietaires[compte];
        if (!c.whitelisted) revert Whitelist__NonInscrit(compte);
        uint256 tantiemes = c.tantiemes;

        _burnTantiemes(compte, tantiemes);
        totalTantiemes -= tantiemes;
        _radier(compte);
        emit CoproprietaireRetire(compte, tantiemes);
    }

    /// @notice Corrige les tantièmes d'un lot (modification du règlement de copropriété).
    function modifierTantiemes(address compte, uint128 nouveau) external onlyRole(SYNDIC_ROLE) registreModifiable {
        Coproprietaire storage c = _coproprietaires[compte];
        if (!c.whitelisted) revert Whitelist__NonInscrit(compte);
        if (nouveau == 0) revert Whitelist__TantiemesInvalides();
        uint128 ancien = c.tantiemes;
        if (nouveau > ancien) {
            _mintTantiemes(compte, nouveau - ancien);
            totalTantiemes += nouveau - ancien;
        } else if (nouveau < ancien) {
            _burnTantiemes(compte, ancien - nouveau);
            totalTantiemes -= ancien - nouveau;
        }
        c.tantiemes = nouveau;
        emit TantiemesModifies(compte, ancien, nouveau);
    }

    /// @notice Cession (vente) de tout ou partie des tantièmes entre deux copropriétaires inscrits.
    /// @dev Si le vendeur cède la totalité de ses tantièmes, il est automatiquement radié
    ///      de la liste blanche (un copropriétaire à 0 tantième n'a pas de sens).
    function cederTantiemes(address vendeur, address acheteur, uint128 montant)
        external
        onlyRole(SYNDIC_ROLE)
        registreModifiable
    {
        Coproprietaire storage v = _coproprietaires[vendeur];
        Coproprietaire storage a = _coproprietaires[acheteur];
        if (!v.whitelisted) revert Whitelist__NonInscrit(vendeur);
        if (!a.whitelisted) revert Whitelist__NonInscrit(acheteur);
        if (montant == 0 || montant > v.tantiemes || vendeur == acheteur) revert Whitelist__TantiemesInvalides();

        _deplacerTantiemes(vendeur, acheteur, montant);
        a.tantiemes += montant;
        v.tantiemes -= montant;
        emit TantiemesCedes(vendeur, acheteur, montant);

        if (v.tantiemes == 0) {
            // Radiation automatique du vendeur (0 tantième, plus aucun jeton).
            _radier(vendeur);
            emit CoproprietaireRetire(vendeur, 0);
        }
    }

    /// @dev Retire `compte` du tableau en O(1) (swap avec le dernier + pop) et révoque son rôle.
    function _radier(address compte) private {
        uint256 idx = _coproprietaires[compte].index - 1;
        uint256 dernier = _listeCoproprietaires.length - 1;
        if (idx != dernier) {
            address deplace = _listeCoproprietaires[dernier];
            _listeCoproprietaires[idx] = deplace;
            _coproprietaires[deplace].index = uint120(idx + 1);
        }
        _listeCoproprietaires.pop();
        delete _coproprietaires[compte];
        _revokeRole(COPROPRIETAIRE_ROLE, compte);
        _apresRadiation(compte);
    }

    /// @dev Point d'extension appelé après la radiation d'un copropriétaire (ex : annuler son mandat).
    function _apresRadiation(address compte) internal virtual {}

    // ---------------------------------------------------------------------
    // Lecture
    // ---------------------------------------------------------------------

    /// @inheritdoc ICoproWhitelist
    function estWhitelist(address compte) public view returns (bool) {
        return _coproprietaires[compte].whitelisted;
    }

    function tantiemesDe(address compte) external view returns (uint256) {
        return _coproprietaires[compte].tantiemes;
    }

    function lotDe(address compte) external view returns (string memory) {
        return _coproprietaires[compte].lot;
    }

    function nombreCoproprietaires() public view returns (uint256) {
        return _listeCoproprietaires.length;
    }

    /// @notice Liste complète (adresses, tantièmes, lots) - utilisée par le front.
    function listeCoproprietaires()
        external
        view
        returns (address[] memory comptes, uint256[] memory tantiemes, string[] memory lots)
    {
        uint256 n = _listeCoproprietaires.length;
        comptes = _listeCoproprietaires;
        tantiemes = new uint256[](n);
        lots = new string[](n);
        for (uint256 i; i < n; ++i) {
            Coproprietaire storage c = _coproprietaires[comptes[i]];
            tantiemes[i] = c.tantiemes;
            lots[i] = c.lot;
        }
    }

    // ---------------------------------------------------------------------
    // Synchronisation Ownable <-> AccessControl (passage de relais entre syndics)
    // ---------------------------------------------------------------------

    /// @dev Appelé par le constructeur d'Ownable puis par transferOwnership.
    function _transferOwnership(address nouveauSyndic) internal virtual override {
        address ancien = owner();
        super._transferOwnership(nouveauSyndic);
        if (ancien != address(0)) {
            _revokeRole(SYNDIC_ROLE, ancien);
            _revokeRole(DEFAULT_ADMIN_ROLE, ancien);
        }
        if (nouveauSyndic != address(0)) {
            _grantRole(DEFAULT_ADMIN_ROLE, nouveauSyndic);
            _grantRole(SYNDIC_ROLE, nouveauSyndic);
        }
    }

    /// @notice Interdit : une copropriété doit toujours avoir un syndic.
    function renounceOwnership() public view override onlyOwner {
        revert Whitelist__RenonciationInterdite();
    }
}
