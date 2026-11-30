/**
 * Exporte l'ABI et le bytecode compilés vers frontend/contracts.json,
 * pour que le site puisse déployer le contrat directement depuis Trust Wallet
 * (aucune clé privée côté serveur / fichier .env).
 *
 *   npm run export:front
 */
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

async function main() {
  const ag = await hre.artifacts.readArtifact("AssembleeGenerale");
  const token = await hre.artifacts.readArtifact("CoproToken");
  const sortie = path.join(__dirname, "..", "frontend", "contracts.json");
  fs.writeFileSync(
    sortie,
    JSON.stringify({
      abiAssembleeGenerale: ag.abi,
      abiCoproToken: token.abi,
      bytecodeAssembleeGenerale: ag.bytecode,
    })
  );
  console.log(`✔ ${path.relative(process.cwd(), sortie)} généré`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
