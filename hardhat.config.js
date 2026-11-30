require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config({ quiet: true });

const { SEPOLIA_RPC_URL, PRIVATE_KEY, MNEMONIC, ETHERSCAN_API_KEY } = process.env;

// Compte syndic : clé privée OU phrase secrète Trust Wallet (chemin Ethereum standard m/44'/60'/0'/0/0)
const comptesSepolia = PRIVATE_KEY
  ? [PRIVATE_KEY.startsWith("0x") ? PRIVATE_KEY : `0x${PRIVATE_KEY}`]
  : MNEMONIC
    ? { mnemonic: MNEMONIC.trim(), path: "m/44'/60'/0'/0", initialIndex: 0, count: 1 }
    : [];

/**
 * Réseaux volontairement limités à :
 *   - hardhat / localhost : tests et démo locale
 *   - sepolia             : testnet Ethereum (chainId 11155111)
 * AUCUN réseau mainnet n'est configuré : impossible de déployer sur la "vraie" blockchain.
 */
/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
    },
  },
  networks: {
    hardhat: {},
    localhost: { url: "http://127.0.0.1:8545" },
    sepolia: {
      url: SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: comptesSepolia,
    },
  },
  etherscan: {
    apiKey: ETHERSCAN_API_KEY || "",
  },
  sourcify: { enabled: false },
  gasReporter: {
    enabled: process.env.REPORT_GAS === "true",
    currency: "EUR",
  },
};
