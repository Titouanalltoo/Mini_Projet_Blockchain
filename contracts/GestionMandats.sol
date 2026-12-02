// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CoproWhitelist} from "./CoproWhitelist.sol";

/// @title GestionMandats - Délégation de vote (pouvoirs / procurations)
/// @notice Un copropriétaire peut confier son vote à un mandataire : un autre copropriétaire
///         ou n'importe quelle personne (adresse), conformément à l'article 22 de la loi de 1965.
/// @dev Règles appliquées (version simplifiée de l'article 22) :
///        - un mandataire reçoit au plus MAX_MANDATS mandats ;
///        - le syndic ne peut pas être mandataire ;
///        - le mandant peut révoquer son mandat, ou voter lui-même tant que le mandataire n'a pas voté.
///      Le mandataire ne reçoit jamais les jetons : lors du vote, ils passent directement du
///      portefeuille du mandant au contrat (le mandant a autorisé le contrat via `approve`),
///      et sont restitués au mandant à la clôture. Un mandataire hors liste blanche ne détient donc
///      jamais de tantièmes.
abstract contract GestionMandats is CoproWhitelist {
    uint256 public constant MAX_MANDATS = 3;

    /// @notice mandant => mandataire (adresse zéro = pas de mandat).
    mapping(address => address) public mandataireDe;
    mapping(address => address[]) private _mandantsDe;

    event MandatDonne(address indexed mandant, address indexed mandataire);
    event MandatRevoque(address indexed mandant, address indexed mandataire);

    error Mandat__MandataireInvalide(address mandataire);
    error Mandat__LimiteAtteinte(address mandataire);
    error Mandat__AucunMandat(address mandant);
    error Mandat__NonMandataire(address mandant, address appelant);

    /// @notice Donne (ou remplace) son mandat de vote.
    function donnerMandat(address mandataire) external onlyRole(COPROPRIETAIRE_ROLE) {
        if (
            mandataire == address(0) || mandataire == msg.sender || mandataire == address(this)
                || hasRole(SYNDIC_ROLE, mandataire)
        ) revert Mandat__MandataireInvalide(mandataire);

        if (mandataireDe[msg.sender] != address(0)) _revoquer(msg.sender);
        if (_mandantsDe[mandataire].length >= MAX_MANDATS) revert Mandat__LimiteAtteinte(mandataire);

        mandataireDe[msg.sender] = mandataire;
        _mandantsDe[mandataire].push(msg.sender);
        emit MandatDonne(msg.sender, mandataire);
    }

    /// @notice Retire son mandat : le copropriétaire vote de nouveau lui-même.
    function revoquerMandat() external {
        if (mandataireDe[msg.sender] == address(0)) revert Mandat__AucunMandat(msg.sender);
        _revoquer(msg.sender);
    }

    /// @notice Copropriétaires représentés par `mandataire`.
    function mandantsDe(address mandataire) external view returns (address[] memory) {
        return _mandantsDe[mandataire];
    }

    function nombreMandats(address mandataire) external view returns (uint256) {
        return _mandantsDe[mandataire].length;
    }

    /// @dev Vérifie que l'appelant peut voter au nom de `mandant`.
    function _verifierMandat(address mandant) internal view {
        if (mandataireDe[mandant] != msg.sender) revert Mandat__NonMandataire(mandant, msg.sender);
        // Un mandataire devenu syndic entre-temps perd le droit de voter pour autrui.
        if (hasRole(SYNDIC_ROLE, msg.sender)) revert Mandat__MandataireInvalide(msg.sender);
    }

    function _revoquer(address mandant) private {
        address mandataire = mandataireDe[mandant];
        delete mandataireDe[mandant];
        address[] storage liste = _mandantsDe[mandataire];
        uint256 n = liste.length;
        for (uint256 i; i < n; ++i) {
            // au plus MAX_MANDATS éléments : boucle bornée
            if (liste[i] == mandant) {
                liste[i] = liste[n - 1];
                liste.pop();
                break;
            }
        }
        emit MandatRevoque(mandant, mandataire);
    }

    /// @dev Un copropriétaire radié perd son mandat.
    function _apresRadiation(address compte) internal virtual override {
        if (mandataireDe[compte] != address(0)) _revoquer(compte);
    }
}
