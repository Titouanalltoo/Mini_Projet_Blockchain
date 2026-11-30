/**
 * Inscrit des copropriétaires (whitelist + mint des tantièmes) et crée une résolution de démo.
 *
 *   npx hardhat run scripts/seed.js --network localhost   -> comptes Hardhat #1..#4
 *   npx hardhat run scripts/seed.js --network sepolia     -> variable COPROPRIETAIRES du .env
 *
 * Format COPROPRIETAIRES : "0xAdresse:tantiemes:Lot;0xAdresse:tantiemes:Lot;..."
 */
const hre = require("hardhat");
const { verifierReseau, lireDeploiement } = require("./utils");

function parserCopros(str) {
  return str
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [adresse, tantiemes, ...lot] = s.split(":");
      return { adresse: adresse.trim(), tantiemes: Number(tantiemes), lot: lot.join(":").trim() || "Lot" };
    });
}

async function main() {
  const { ethers } = hre;
  const chainId = await verifierReseau(ethers);
  const dep = lireDeploiement(chainId);
  const ag = await ethers.getContractAt("AssembleeGenerale", dep.assembleeGenerale);

  let copros;
  if (process.env.COPROPRIETAIRES) {
    copros = parserCopros(process.env.COPROPRIETAIRES);
  } else if (chainId === 31337) {
    const s = await ethers.getSigners();
    copros = [
      { adresse: s[1].address, tantiemes: 320, lot: "Lot 1 - Appartement A (RDC)" },
      { adresse: s[2].address, tantiemes: 280, lot: "Lot 2 - Appartement B (1er)" },
      { adresse: s[3].address, tantiemes: 250, lot: "Lot 3 - Appartement C (2e)" },
      { adresse: s[4].address, tantiemes: 150, lot: "Lot 4 - Local commercial" },
    ];
  } else {
    throw new Error("Renseignez COPROPRIETAIRES dans le .env pour Sepolia.");
  }

  const aInscrire = [];
  for (const c of copros) {
    if (!ethers.isAddress(c.adresse) || !(c.tantiemes > 0)) throw new Error(`Entrée invalide : ${JSON.stringify(c)}`);
    if (await ag.estWhitelist(c.adresse)) console.log(`= déjà inscrit : ${c.adresse}`);
    else aInscrire.push(c);
  }

  if (aInscrire.length) {
    const tx = await ag.ajouterCoproprietaires(
      aInscrire.map((c) => c.adresse),
      aInscrire.map((c) => c.tantiemes),
      aInscrire.map((c) => c.lot)
    );
    const r = await tx.wait();
    console.log(`✔ ${aInscrire.length} copropriétaire(s) inscrit(s) - gas ${r.gasUsed}`);
    aInscrire.forEach((c) => console.log(`   ${c.adresse}  ${c.tantiemes} tantièmes  (${c.lot})`));
  }

  if ((await ag.nombreResolutions()) === 0n) {
    const tx = await ag.creerResolution(
      "Résolution n°1 - Approbation des comptes 2025",
      "Approbation des comptes de l'exercice 2025 et quitus au syndic.",
      0, // Article 24
      0
    );
    await tx.wait();
    console.log("✔ Résolution de démonstration créée (article 24)");
  }
  console.log(`Total tantièmes : ${await ag.totalTantiemes()}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
