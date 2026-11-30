/**
 * Déploiement du contrat AssembleeGenerale (qui déploie lui-même le jeton CoproToken).
 *
 *   npx hardhat run scripts/deploy.js --network localhost
 *   npx hardhat run scripts/deploy.js --network sepolia
 *
 * Écrit :
 *   - deployments/<reseau>.json          (adresses + infos, à commiter pour Sepolia)
 *   - frontend/deployments/<reseau>.json (adresses + ABI lus par le front)
 */
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { verifierReseau, FICHIER_DEPLOIEMENT, RESEAUX_AUTORISES } = require("./utils");

async function main() {
  const { ethers } = hre;
  const chainId = await verifierReseau(ethers);
  const reseau = RESEAUX_AUTORISES[chainId];

  const [syndic] = await ethers.getSigners();
  if (!syndic) throw new Error("Aucun compte : renseignez PRIVATE_KEY ou MNEMONIC dans le fichier .env");
  const solde = await ethers.provider.getBalance(syndic.address);
  console.log(`Réseau      : ${reseau} (chainId ${chainId})`);
  console.log(`Syndic      : ${syndic.address}`);
  console.log(`Solde       : ${ethers.formatEther(solde)} ETH`);

  const params = [
    syndic.address,
    process.env.COPRO_IMMATRICULATION || "AB1-234-567",
    process.env.COPRO_ADRESSE || "12 rue des Tilleuls, 75012 Paris",
    process.env.COPRO_REFERENCE_AG || "AGO-2026-01",
    process.env.TOKEN_NOM || "Tantiemes Residence Les Tilleuls",
    process.env.TOKEN_SYMBOLE || "TLT",
  ];

  const AG = await ethers.getContractFactory("AssembleeGenerale");
  const ag = await AG.deploy(...params);
  const tx = ag.deploymentTransaction();
  console.log(`Tx          : ${tx.hash}`);
  const receipt = await tx.wait(chainId === 31337 ? 1 : 2);
  const adresseAG = await ag.getAddress();
  const adresseToken = await ag.token();

  console.log(`AssembleeGenerale : ${adresseAG}`);
  console.log(`CoproToken        : ${adresseToken}`);
  console.log(`Gas utilisé       : ${receipt.gasUsed} (${ethers.formatEther(receipt.gasUsed * receipt.gasPrice)} ETH)`);
  if (chainId === 11155111) {
    console.log(`Etherscan         : https://sepolia.etherscan.io/address/${adresseAG}`);
  }

  const deploiement = {
    reseau,
    chainId,
    assembleeGenerale: adresseAG,
    coproToken: adresseToken,
    syndic: syndic.address,
    blocDeploiement: receipt.blockNumber,
    txDeploiement: tx.hash,
    constructeur: params,
    date: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(FICHIER_DEPLOIEMENT(chainId)), { recursive: true });
  fs.writeFileSync(FICHIER_DEPLOIEMENT(chainId), JSON.stringify(deploiement, null, 2));

  // Export pour le front : adresses + ABI
  const abiAG = (await hre.artifacts.readArtifact("AssembleeGenerale")).abi;
  const abiToken = (await hre.artifacts.readArtifact("CoproToken")).abi;
  const dossierFront = path.join(__dirname, "..", "frontend", "deployments");
  fs.mkdirSync(dossierFront, { recursive: true });
  fs.writeFileSync(
    path.join(dossierFront, `${reseau}.json`),
    JSON.stringify({ ...deploiement, abiAssembleeGenerale: abiAG, abiCoproToken: abiToken }, null, 2)
  );
  console.log(`\n✔ Déploiement enregistré dans deployments/${reseau}.json et frontend/deployments/${reseau}.json`);

  // Vérification Etherscan (optionnelle)
  if (chainId === 11155111 && process.env.ETHERSCAN_API_KEY) {
    console.log("Vérification du code source sur Etherscan...");
    try {
      await hre.run("verify:verify", { address: adresseAG, constructorArguments: params });
    } catch (e) {
      console.log(`Vérification non effectuée : ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
