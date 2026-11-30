// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ICoproWhitelist} from "./interfaces/ICoproWhitelist.sol";

/// @title CoproToken - Jeton de tantièmes de la copropriété
/// @notice 1 jeton = 1 tantième. Le jeton est indivisible (0 décimale).
/// @dev Le jeton est déployé PAR le contrat AssembleeGenerale (son constructeur fait
///      `new CoproToken(...)`), qui devient donc l'unique adresse `assemblee`.
///
///      Règles de verrouillage appliquées dans `_update` (point de passage unique
///      d'OpenZeppelin v5 pour mint / burn / transfer / transferFrom) :
///        1. Le destinataire doit être whitelisté (ou être le contrat de vote lui-même).
///        2. Un transfert entre deux comptes n'est possible que s'il est initié par le
///           contrat de vote (dépôt du vote, restitution, cession de lot). Un copropriétaire
///           ne peut donc pas « vendre » ses tantièmes en dehors du registre officiel,
///           ce qui garantit l'association stricte adresse <-> tantièmes.
contract CoproToken is ERC20 {
    /// @notice Contrat AssembleeGenerale propriétaire du jeton (registre + moteur de vote).
    address public immutable assemblee;

    error CoproToken__AppelantNonAutorise(address appelant);
    error CoproToken__DestinataireNonWhitelist(address destinataire);
    error CoproToken__TransfertDirectInterdit();

    modifier seulementAssemblee() {
        if (msg.sender != assemblee) revert CoproToken__AppelantNonAutorise(msg.sender);
        _;
    }

    constructor(string memory nom, string memory symbole) ERC20(nom, symbole) {
        assemblee = msg.sender;
    }

    /// @notice Les tantièmes sont des unités entières.
    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice Émission des tantièmes lors de l'inscription d'un copropriétaire.
    function mint(address to, uint256 montant) external seulementAssemblee {
        _mint(to, montant);
    }

    /// @notice Destruction des tantièmes lors de la radiation / modification d'un lot.
    function burn(address from, uint256 montant) external seulementAssemblee {
        _burn(from, montant);
    }

    /// @notice Transfert administratif (cession d'un lot entre copropriétaires, acté par le syndic).
    function transfertAdministratif(address from, address to, uint256 montant) external seulementAssemblee {
        _transfer(from, to, montant);
    }

    /// @dev Hook unique OpenZeppelin v5 : appliqué à mint, burn, transfer et transferFrom.
    function _update(address from, address to, uint256 value) internal override {
        // (1) Aucun jeton ne peut arriver sur une adresse hors whitelist.
        if (to != address(0) && to != assemblee && !ICoproWhitelist(assemblee).estWhitelist(to)) {
            revert CoproToken__DestinataireNonWhitelist(to);
        }
        // (2) Les transferts « compte -> compte » passent obligatoirement par le contrat de vote.
        if (from != address(0) && to != address(0) && msg.sender != assemblee) {
            revert CoproToken__TransfertDirectInterdit();
        }
        super._update(from, to, value);
    }
}
