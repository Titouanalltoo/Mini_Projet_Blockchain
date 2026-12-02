const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const Choix = { Aucun: 0, Pour: 1, Contre: 2, Abstention: 3 };
const Statut = { EnCours: 0, Approuvee: 1, Rejetee: 2, Cloturee: 3 };
const Majorite = { Article24: 0, Article25: 1, Article26: 2 };

describe("AssembleeGenerale", function () {
  async function deployFixture() {
    const [syndic, alice, bob, carol, dave, intrus, nouveauSyndic] = await ethers.getSigners();
    const AG = await ethers.getContractFactory("AssembleeGenerale");
    const ag = await AG.deploy(
      syndic.address,
      "AB1-234-567",
      "12 rue des Tilleuls, 75012 Paris",
      "AGO-2026-01",
      "Tantiemes Les Tilleuls",
      "TLT"
    );
    const token = await ethers.getContractAt("CoproToken", await ag.token());
    return { ag, token, syndic, alice, bob, carol, dave, intrus, nouveauSyndic };
  }

  // 1000 tantièmes : alice 400, bob 350, carol 250
  async function withCoprosFixture() {
    const f = await deployFixture();
    const { ag, alice, bob, carol } = f;
    await ag.ajouterCoproprietaires(
      [alice.address, bob.address, carol.address],
      [400, 350, 250],
      ["Lot 1 - Apt A", "Lot 2 - Apt B", "Lot 3 - Commerce"]
    );
    return f;
  }

  async function voter(ag, token, signer, id, choix) {
    const bal = await token.balanceOf(signer.address);
    await token.connect(signer).approve(await ag.getAddress(), bal);
    return ag.connect(signer).voter(id, choix);
  }

  describe("Déploiement", function () {
    it("enregistre les infos de la copropriété et le jeton", async function () {
      const { ag, token, syndic } = await loadFixture(deployFixture);
      const infos = await ag.infos();
      expect(infos.immatriculation).to.equal("AB1-234-567");
      expect(infos.adresse).to.equal("12 rue des Tilleuls, 75012 Paris");
      expect(infos.referenceAG).to.equal("AGO-2026-01");
      expect(await token.assemblee()).to.equal(await ag.getAddress());
      expect(await token.decimals()).to.equal(0);
      expect(await token.symbol()).to.equal("TLT");
      expect(await ag.owner()).to.equal(syndic.address);
      expect(await ag.hasRole(await ag.SYNDIC_ROLE(), syndic.address)).to.be.true;
      expect(await ag.hasRole(await ag.DEFAULT_ADMIN_ROLE(), syndic.address)).to.be.true;
    });
  });

  describe("Whitelist et rôles", function () {
    it("mint exactement les tantièmes et attribue COPROPRIETAIRE_ROLE", async function () {
      const { ag, token, alice } = await loadFixture(withCoprosFixture);
      expect(await token.balanceOf(alice.address)).to.equal(400);
      expect(await token.totalSupply()).to.equal(1000);
      expect(await ag.totalTantiemes()).to.equal(1000);
      expect(await ag.estWhitelist(alice.address)).to.be.true;
      expect(await ag.tantiemesDe(alice.address)).to.equal(400);
      expect(await ag.lotDe(alice.address)).to.equal("Lot 1 - Apt A");
      expect(await ag.hasRole(await ag.COPROPRIETAIRE_ROLE(), alice.address)).to.be.true;
      const [comptes, tantiemes] = await ag.listeCoproprietaires();
      expect(comptes.length).to.equal(3);
      expect(tantiemes.map(Number)).to.deep.equal([400, 350, 250]);
    });

    it("refuse la gestion de la whitelist à un non-syndic", async function () {
      const { ag, alice, intrus } = await loadFixture(withCoprosFixture);
      await expect(ag.connect(alice).ajouterCoproprietaire(intrus.address, 10, "x"))
        .to.be.revertedWithCustomError(ag, "AccessControlUnauthorizedAccount");
    });

    it("refuse un double ajout, 0 tantième et l'adresse zéro", async function () {
      const { ag, alice } = await loadFixture(withCoprosFixture);
      await expect(ag.ajouterCoproprietaire(alice.address, 10, "x")).to.be.revertedWithCustomError(ag, "Whitelist__DejaInscrit");
      await expect(ag.ajouterCoproprietaire(ethers.ZeroAddress, 10, "x")).to.be.revertedWithCustomError(ag, "Whitelist__AdresseInvalide");
      const w = ethers.Wallet.createRandom();
      await expect(ag.ajouterCoproprietaire(w.address, 0, "x")).to.be.revertedWithCustomError(ag, "Whitelist__TantiemesInvalides");
    });

    it("radie un copropriétaire : burn + rôle révoqué + liste compactée", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      await ag.retirerCoproprietaire(alice.address);
      expect(await ag.estWhitelist(alice.address)).to.be.false;
      expect(await token.balanceOf(alice.address)).to.equal(0);
      expect(await ag.totalTantiemes()).to.equal(600);
      expect(await ag.hasRole(await ag.COPROPRIETAIRE_ROLE(), alice.address)).to.be.false;
      const [comptes] = await ag.listeCoproprietaires();
      expect([...comptes].sort()).to.deep.equal([bob.address, carol.address].sort());
    });

    it("modifie les tantièmes (mint / burn de la différence)", async function () {
      const { ag, token, alice } = await loadFixture(withCoprosFixture);
      await ag.modifierTantiemes(alice.address, 500);
      expect(await token.balanceOf(alice.address)).to.equal(500);
      await ag.modifierTantiemes(alice.address, 100);
      expect(await token.balanceOf(alice.address)).to.equal(100);
      expect(await ag.totalTantiemes()).to.equal(700);
    });

    it("cède des tantièmes (vente de lot) et radie le vendeur s'il n'a plus rien", async function () {
      const { ag, token, alice, bob } = await loadFixture(withCoprosFixture);
      await ag.cederTantiemes(alice.address, bob.address, 100);
      expect(await token.balanceOf(alice.address)).to.equal(300);
      expect(await token.balanceOf(bob.address)).to.equal(450);
      await ag.cederTantiemes(alice.address, bob.address, 300);
      expect(await ag.estWhitelist(alice.address)).to.be.false;
      expect(await ag.tantiemesDe(bob.address)).to.equal(750);
      expect(await ag.nombreCoproprietaires()).to.equal(2);
    });

    it("transfère l'ownership et les rôles au nouveau syndic", async function () {
      const { ag, syndic, nouveauSyndic, intrus } = await loadFixture(withCoprosFixture);
      await ag.transferOwnership(nouveauSyndic.address);
      expect(await ag.owner()).to.equal(nouveauSyndic.address);
      expect(await ag.hasRole(await ag.SYNDIC_ROLE(), nouveauSyndic.address)).to.be.true;
      expect(await ag.hasRole(await ag.SYNDIC_ROLE(), syndic.address)).to.be.false;
      expect(await ag.hasRole(await ag.DEFAULT_ADMIN_ROLE(), syndic.address)).to.be.false;
      await expect(ag.ajouterCoproprietaire(intrus.address, 10, "x"))
        .to.be.revertedWithCustomError(ag, "AccessControlUnauthorizedAccount");
      await ag.connect(nouveauSyndic).ajouterCoproprietaire(intrus.address, 10, "x");
    });

    it("interdit renounceOwnership", async function () {
      const { ag } = await loadFixture(deployFixture);
      await expect(ag.renounceOwnership()).to.be.revertedWithCustomError(ag, "Whitelist__RenonciationInterdite");
    });
  });

  describe("Verrouillage du jeton", function () {
    it("interdit les transferts directs entre copropriétaires", async function () {
      const { token, alice, bob } = await loadFixture(withCoprosFixture);
      await expect(token.connect(alice).transfer(bob.address, 10))
        .to.be.revertedWithCustomError(token, "CoproToken__TransfertDirectInterdit");
    });

    it("interdit tout transfert vers une adresse non whitelistée", async function () {
      const { token, alice, intrus } = await loadFixture(withCoprosFixture);
      await expect(token.connect(alice).transfer(intrus.address, 10))
        .to.be.revertedWithCustomError(token, "CoproToken__DestinataireNonWhitelist");
      await token.connect(alice).approve(intrus.address, 10);
      await expect(token.connect(intrus).transferFrom(alice.address, intrus.address, 10))
        .to.be.revertedWithCustomError(token, "CoproToken__DestinataireNonWhitelist");
    });

    it("réserve mint / burn au contrat d'AG", async function () {
      const { token, syndic, alice } = await loadFixture(withCoprosFixture);
      await expect(token.connect(syndic).mint(alice.address, 1))
        .to.be.revertedWithCustomError(token, "CoproToken__AppelantNonAutorise");
      await expect(token.connect(syndic).burn(alice.address, 1))
        .to.be.revertedWithCustomError(token, "CoproToken__AppelantNonAutorise");
    });
  });

  describe("Résolutions et vote", function () {
    it("crée une résolution (syndic uniquement)", async function () {
      const { ag, alice } = await loadFixture(withCoprosFixture);
      await expect(ag.creerResolution("Ravalement", "Ravalement de façade", Majorite.Article24, 0))
        .to.emit(ag, "ResolutionCreee").withArgs(0, "Ravalement", Majorite.Article24, 0);
      expect(await ag.nombreResolutions()).to.equal(1);
      const r = await ag.resolution(0);
      expect(r.statut).to.equal(Statut.EnCours);
      expect(r.titre).to.equal("Ravalement");
      await expect(ag.connect(alice).creerResolution("x", "", 0, 0))
        .to.be.revertedWithCustomError(ag, "AccessControlUnauthorizedAccount");
    });

    it("dépose les jetons sur le contrat et comptabilise le vote", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await expect(voter(ag, token, alice, 0, Choix.Pour))
        .to.emit(ag, "VoteEnregistre").withArgs(0, alice.address, Choix.Pour, 400);
      await voter(ag, token, bob, 0, Choix.Contre);
      await voter(ag, token, carol, 0, Choix.Abstention);

      expect(await token.balanceOf(alice.address)).to.equal(0);
      expect(await token.balanceOf(await ag.getAddress())).to.equal(1000);
      expect(await ag.jetonsVerrouilles()).to.equal(1000);
      const r = await ag.resolution(0);
      expect(r.pour).to.equal(400);
      expect(r.contre).to.equal(350);
      expect(r.abstention).to.equal(250);
      expect(r.nbVotants).to.equal(3);
      const d = await ag.voteDe(0, bob.address);
      expect(d.choix).to.equal(Choix.Contre);
      expect(d.poids).to.equal(350);
    });

    it("refuse : double vote, non-copropriétaire, choix Aucun, sans approve", async function () {
      const { ag, token, alice, bob, intrus } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await expect(ag.connect(bob).voter(0, Choix.Pour)).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
      await voter(ag, token, alice, 0, Choix.Pour);
      await expect(ag.connect(alice).voter(0, Choix.Contre)).to.be.revertedWithCustomError(ag, "AG__DejaVote");
      await expect(ag.connect(intrus).voter(0, Choix.Pour)).to.be.revertedWithCustomError(ag, "AccessControlUnauthorizedAccount");
      await expect(ag.connect(bob).voter(0, Choix.Aucun)).to.be.revertedWithCustomError(ag, "AG__ChoixInvalide");
      await expect(ag.connect(bob).voter(5, Choix.Pour)).to.be.revertedWithCustomError(ag, "AG__ResolutionInconnue");
    });

    it("jetons engagés sur une résolution => indisponibles pour une autre tant qu'elle n'est pas close", async function () {
      const { ag, token, alice } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await ag.creerResolution("R2", "", Majorite.Article24, 0);
      await voter(ag, token, alice, 0, Choix.Pour);
      await expect(ag.connect(alice).voter(1, Choix.Pour)).to.be.revertedWithCustomError(ag, "AG__AucunJetonDisponible");
      await ag.cloturerResolution(0);
      await voter(ag, token, alice, 1, Choix.Contre); // réutilisation après restitution
      expect((await ag.resolution(1)).contre).to.equal(400);
    });

    it("respecte la date limite", async function () {
      const { ag, token, alice } = await loadFixture(withCoprosFixture);
      const fin = (await time.latest()) + 3600;
      await ag.creerResolution("R1", "", Majorite.Article24, fin);
      await time.increaseTo(fin + 1);
      await expect(voter(ag, token, alice, 0, Choix.Pour)).to.be.revertedWithCustomError(ag, "AG__DateLimiteDepassee");
      await expect(ag.creerResolution("R2", "", Majorite.Article24, 1)).to.be.revertedWithCustomError(ag, "AG__DateLimiteInvalide");
    });

    it("fige le registre pendant un vote", async function () {
      const { ag, intrus } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await expect(ag.ajouterCoproprietaire(intrus.address, 10, "x")).to.be.revertedWithCustomError(ag, "Whitelist__VoteEnCours");
      await ag.cloturerResolution(0);
      await ag.ajouterCoproprietaire(intrus.address, 10, "x");
    });
  });

  describe("Clôture, résultat et restitution", function () {
    it("restitue automatiquement les jetons aux portefeuilles d'origine", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await voter(ag, token, alice, 0, Choix.Pour);
      await voter(ag, token, bob, 0, Choix.Contre);
      await voter(ag, token, carol, 0, Choix.Abstention);

      await expect(ag.cloturerResolution(0))
        .to.emit(ag, "ResolutionCloturee").withArgs(0, Statut.Approuvee, 400, 350, 250)
        .and.to.emit(ag, "JetonsRestitues").withArgs(0, alice.address, 400);

      expect(await token.balanceOf(alice.address)).to.equal(400);
      expect(await token.balanceOf(bob.address)).to.equal(350);
      expect(await token.balanceOf(carol.address)).to.equal(250);
      expect(await token.balanceOf(await ag.getAddress())).to.equal(0);
      expect(await ag.jetonsVerrouilles()).to.equal(0);
      expect(await ag.restitutionTerminee(0)).to.be.true;
      expect((await ag.voteDe(0, alice.address)).restitue).to.be.true;
      await expect(ag.cloturerResolution(0)).to.be.revertedWithCustomError(ag, "AG__ResolutionNonOuverte");
      await expect(ag.restituerJetons(0, 10)).to.be.revertedWithCustomError(ag, "AG__RestitutionTerminee");
    });

    it("seul le syndic clôture avant la date limite ; n'importe qui après", async function () {
      const { ag, token, alice, intrus } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await expect(ag.connect(alice).cloturerResolution(0)).to.be.revertedWithCustomError(ag, "AG__ClotureReserveeAuSyndic");

      const fin = (await time.latest()) + 3600;
      await ag.creerResolution("R2", "", Majorite.Article24, fin);
      await voter(ag, token, alice, 1, Choix.Pour);
      await expect(ag.connect(intrus).cloturerResolution(1)).to.be.revertedWithCustomError(ag, "AG__ClotureReserveeAuSyndic");
      await time.increaseTo(fin + 1);
      await ag.connect(intrus).cloturerResolution(1); // personne ne reste bloqué si le syndic est absent
      expect((await ag.resolution(1)).statut).to.equal(Statut.Approuvee);
      expect(await token.balanceOf(alice.address)).to.equal(400);
    });

    it("Article 24 : Contre >= Pour => Rejetée ; aucun suffrage exprimé => Clôturée", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await voter(ag, token, alice, 0, Choix.Contre);
      await voter(ag, token, bob, 0, Choix.Pour);
      await ag.cloturerResolution(0);
      expect((await ag.resolution(0)).statut).to.equal(Statut.Rejetee);

      await ag.creerResolution("R2", "", Majorite.Article24, 0);
      await voter(ag, token, carol, 1, Choix.Abstention);
      await ag.cloturerResolution(1);
      expect((await ag.resolution(1)).statut).to.equal(Statut.Cloturee);
    });

    it("Article 25 : majorité absolue de tous les tantièmes", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      // 250 Pour sur 1000 : majorité des exprimés mais pas absolue (et < 1/3 : pas de passerelle)
      await ag.creerResolution("R1", "", Majorite.Article25, 0);
      await voter(ag, token, carol, 0, Choix.Pour);
      await ag.cloturerResolution(0);
      expect((await ag.resolution(0)).statut).to.equal(Statut.Rejetee);
      expect(await ag.nombreResolutions()).to.equal(1);
      // 750 Pour sur 1000
      await ag.creerResolution("R2", "", Majorite.Article25, 0);
      await voter(ag, token, alice, 1, Choix.Pour);
      await voter(ag, token, bob, 1, Choix.Pour);
      await ag.cloturerResolution(1);
      expect((await ag.resolution(1)).statut).to.equal(Statut.Approuvee);
    });

    it("Article 26 : double majorité (membres + 2/3 des tantièmes)", async function () {
      const { ag, token, alice, bob, carol } = await loadFixture(withCoprosFixture);
      // 750/1000 >= 2/3 et 2 membres sur 3 => approuvée
      await ag.creerResolution("R1", "", Majorite.Article26, 0);
      await voter(ag, token, alice, 0, Choix.Pour);
      await voter(ag, token, bob, 0, Choix.Pour);
      await ag.cloturerResolution(0);
      expect((await ag.resolution(0)).statut).to.equal(Statut.Approuvee);
      // 650/1000 < 2/3 => rejetée
      await ag.creerResolution("R2", "", Majorite.Article26, 0);
      await voter(ag, token, alice, 1, Choix.Pour);
      await voter(ag, token, carol, 1, Choix.Pour);
      await ag.cloturerResolution(1);
      expect((await ag.resolution(1)).statut).to.equal(Statut.Rejetee);
    });

    it("passerelle art. 25-1 : art. 25 rejeté avec au moins 1/3 => second vote art. 24 ouvert automatiquement", async function () {
      const { ag, token, alice, bob } = await loadFixture(withCoprosFixture);
      const fin = (await time.latest()) + 3600;
      await ag.creerResolution("Changement de syndic", "Désignation", Majorite.Article25, fin);
      await voter(ag, token, alice, 0, Choix.Pour); // 400/1000 : pas la majorité absolue, mais >= 1/3
      await expect(ag.cloturerResolution(0)).to.emit(ag, "SecondVoteOuvert").withArgs(0, 1, Majorite.Article24);

      expect((await ag.resolution(0)).statut).to.equal(Statut.Rejetee);
      const r = await ag.resolution(1);
      expect(r.statut).to.equal(Statut.EnCours);
      expect(r.majorite).to.equal(Majorite.Article24);
      expect(r.secondVote).to.be.true;
      expect(r.origine).to.equal(0);
      expect(r.titre).to.equal("Changement de syndic");
      expect(r.dateLimite).to.be.greaterThan(0n);

      // les jetons ont été rendus : on peut revoter tout de suite
      await voter(ag, token, alice, 1, Choix.Pour);
      await voter(ag, token, bob, 1, Choix.Contre);
      await ag.cloturerResolution(1);
      expect((await ag.resolution(1)).statut).to.equal(Statut.Approuvee); // 400 > 350
      expect(await ag.nombreResolutions()).to.equal(2); // un second vote ne relance pas de passerelle
    });

    it("pas de passerelle si le Pour n'atteint pas 1/3", async function () {
      const { ag, token, carol } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("R", "", Majorite.Article25, 0);
      await voter(ag, token, carol, 0, Choix.Pour); // 250 < 333
      await expect(ag.cloturerResolution(0)).to.not.emit(ag, "SecondVoteOuvert");
      expect(await ag.nombreResolutions()).to.equal(1);
    });

    it("passerelle art. 26-1 : art. 26 rejeté, moitié des votants et 1/3 => second vote art. 25", async function () {
      const { ag, token, alice, carol } = await loadFixture(withCoprosFixture);
      await ag.creerResolution("Modification du règlement", "", Majorite.Article26, 0);
      await voter(ag, token, alice, 0, Choix.Pour);   // 1 Pour sur 2 votants, 400 >= 1/3
      await voter(ag, token, carol, 0, Choix.Contre);
      await expect(ag.cloturerResolution(0)).to.emit(ag, "SecondVoteOuvert").withArgs(0, 1, Majorite.Article25);
      expect((await ag.resolution(1)).majorite).to.equal(Majorite.Article25);
    });

    it("restitution par lots quand il y a plus de LOT_RESTITUTION votants", async function () {
      const { ag, token, syndic } = await loadFixture(deployFixture);
      const lot = Number(await ag.LOT_RESTITUTION());
      const n = lot + 5;
      const wallets = [];
      for (let i = 0; i < n; i++) {
        const w = ethers.Wallet.createRandom().connect(ethers.provider);
        wallets.push(w);
        await syndic.sendTransaction({ to: w.address, value: ethers.parseEther("0.05") });
      }
      const addrs = wallets.map((w) => w.address);
      // inscription par paquets de 40 (un seul batch de 155 dépasserait le gas limit d'un bloc)
      for (let i = 0; i < n; i += 40) {
        const part = addrs.slice(i, i + 40);
        await ag.ajouterCoproprietaires(part, part.map(() => 10), part.map((_, j) => `Lot ${i + j}`));
      }
      await ag.creerResolution("Grande AG", "", Majorite.Article24, 0);
      for (const w of wallets) await voter(ag, token, w, 0, Choix.Pour);

      await ag.cloturerResolution(0);
      expect(await ag.restitutionTerminee(0)).to.be.false;
      expect(await ag.jetonsVerrouilles()).to.equal(50);
      // registre toujours figé tant que tout n'est pas restitué
      await expect(ag.ajouterCoproprietaire(syndic.address, 1, "x")).to.be.revertedWithCustomError(ag, "Whitelist__VoteEnCours");

      await ag.connect(wallets[0]).restituerJetons(0, 100); // n'importe qui peut finir
      expect(await ag.restitutionTerminee(0)).to.be.true;
      expect(await token.balanceOf(await ag.getAddress())).to.equal(0);
      expect(await token.balanceOf(wallets[n - 1].address)).to.equal(10);
    });
  });

  describe("Délégation de mandat", function () {
    const MAX = ethers.MaxUint256;

    it("mandat à une personne extérieure : elle vote, les jetons ne passent jamais par elle", async function () {
      const { ag, token, alice, intrus } = await loadFixture(withCoprosFixture);
      await expect(ag.connect(alice).donnerMandat(intrus.address)).to.emit(ag, "MandatDonne").withArgs(alice.address, intrus.address);
      await token.connect(alice).approve(await ag.getAddress(), MAX); // autorise le contrat une fois pour toutes
      expect(await ag.mandataireDe(alice.address)).to.equal(intrus.address);
      expect(await ag.mandantsDe(intrus.address)).to.deep.equal([alice.address]);

      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await expect(ag.connect(intrus).voterParMandat(0, alice.address, Choix.Pour))
        .to.emit(ag, "VoteParMandat").withArgs(0, alice.address, intrus.address);
      const d = await ag.voteDe(0, alice.address);
      expect(d.poids).to.equal(400);
      expect(d.parMandat).to.be.true;
      expect(await token.balanceOf(intrus.address)).to.equal(0);

      await ag.cloturerResolution(0);
      expect(await token.balanceOf(alice.address)).to.equal(400); // restitué au mandant
      expect(await token.balanceOf(intrus.address)).to.equal(0);
    });

    it("mandat à un autre copropriétaire : il vote pour lui et pour son mandant", async function () {
      const { ag, token, alice, bob } = await loadFixture(withCoprosFixture);
      await ag.connect(alice).donnerMandat(bob.address);
      await token.connect(alice).approve(await ag.getAddress(), MAX);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);
      await voter(ag, token, bob, 0, Choix.Contre);
      await ag.connect(bob).voterParMandat(0, alice.address, Choix.Pour);
      const r = await ag.resolution(0);
      expect(r.pour).to.equal(400);
      expect(r.contre).to.equal(350);
      expect(r.nbVotants).to.equal(2);
    });

    it("règles : 3 mandats maximum, pas le syndic, pas soi-même", async function () {
      const { ag, syndic, alice, bob, carol, dave, intrus } = await loadFixture(withCoprosFixture);
      await ag.ajouterCoproprietaire(dave.address, 100, "Lot 4");
      await expect(ag.connect(alice).donnerMandat(syndic.address)).to.be.revertedWithCustomError(ag, "Mandat__MandataireInvalide");
      await expect(ag.connect(alice).donnerMandat(alice.address)).to.be.revertedWithCustomError(ag, "Mandat__MandataireInvalide");
      await expect(ag.connect(intrus).donnerMandat(alice.address)).to.be.revertedWithCustomError(ag, "AccessControlUnauthorizedAccount");
      for (const c of [alice, bob, carol]) await ag.connect(c).donnerMandat(intrus.address);
      expect(await ag.nombreMandats(intrus.address)).to.equal(3);
      await expect(ag.connect(dave).donnerMandat(intrus.address)).to.be.revertedWithCustomError(ag, "Mandat__LimiteAtteinte");
    });

    it("révocation, vote direct du mandant et non-mandataire refusés", async function () {
      const { ag, token, alice, bob, intrus } = await loadFixture(withCoprosFixture);
      await ag.connect(alice).donnerMandat(intrus.address);
      await token.connect(alice).approve(await ag.getAddress(), MAX);
      await ag.creerResolution("R1", "", Majorite.Article24, 0);

      await expect(ag.connect(bob).voterParMandat(0, alice.address, Choix.Pour)).to.be.revertedWithCustomError(ag, "Mandat__NonMandataire");
      await ag.connect(alice).voter(0, Choix.Contre); // le mandant peut voter lui-même
      await expect(ag.connect(intrus).voterParMandat(0, alice.address, Choix.Pour)).to.be.revertedWithCustomError(ag, "AG__DejaVote");

      await ag.connect(alice).revoquerMandat();
      expect(await ag.mandataireDe(alice.address)).to.equal(ethers.ZeroAddress);
      expect(await ag.nombreMandats(intrus.address)).to.equal(0);
      await expect(ag.connect(alice).revoquerMandat()).to.be.revertedWithCustomError(ag, "Mandat__AucunMandat");
    });

    it("un copropriétaire radié perd son mandat", async function () {
      const { ag, alice, intrus } = await loadFixture(withCoprosFixture);
      await ag.connect(alice).donnerMandat(intrus.address);
      await ag.retirerCoproprietaire(alice.address);
      expect(await ag.mandataireDe(alice.address)).to.equal(ethers.ZeroAddress);
      expect(await ag.nombreMandats(intrus.address)).to.equal(0);
    });
  });
});
