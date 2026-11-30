// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ICoproWhitelist
/// @notice Interface minimale du registre de la copropriété, interrogée par le jeton
///         ERC-20 pour refuser tout transfert vers une adresse hors liste blanche.
interface ICoproWhitelist {
    /// @return true si `compte` est un copropriétaire inscrit dans la liste blanche.
    function estWhitelist(address compte) external view returns (bool);
}
