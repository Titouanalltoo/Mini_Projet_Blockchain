const fs = require("fs");
const path = require("path");

/** Seuls réseaux autorisés : Hardhat local (31337) et Sepolia (11155111). */
const RESEAUX_AUTORISES = { 31337: "localhost", 11155111: "sepolia" };

async function verifierReseau(ethers) {
  const { chainId } = await ethers.provider.getNetwork();
  const id = Number(chainId);
  if (!RESEAUX_AUTORISES[id]) {
    throw new Error(
      `⛔ chainId ${id} refusé. Ce projet ne se déploie que sur Hardhat local (31337) ou Sepolia (11155111).`
    );
  }
  return id;
}

const FICHIER_DEPLOIEMENT = (chainId) =>
  path.join(__dirname, "..", "deployments", `${RESEAUX_AUTORISES[chainId]}.json`);

function lireDeploiement(chainId) {
  const f = FICHIER_DEPLOIEMENT(chainId);
  if (!fs.existsSync(f)) throw new Error(`Aucun déploiement trouvé (${f}). Lancez d'abord le script deploy.`);
  return JSON.parse(fs.readFileSync(f, "utf8"));
}

module.exports = { verifierReseau, FICHIER_DEPLOIEMENT, lireDeploiement, RESEAUX_AUTORISES };
