const { expect } = require("chai");
const { ethers } = require("hardhat");

const NATIVE = ethers.ZeroAddress;
const DAY = 24 * 60 * 60;

function mandateDomain(chainId, verifyingContract) {
  return {
    name: "AgentEscrowHSK",
    version: "1",
    chainId,
    verifyingContract,
  };
}

const MANDATE_TYPES = {
  Mandate: [
    { name: "payer", type: "address" },
    { name: "payee", type: "address" },
    { name: "token", type: "address" },
    { name: "totalAmount", type: "uint256" },
    { name: "taskId", type: "bytes32" },
    { name: "nonce", type: "uint256" },
    { name: "expiry", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "milestonesHash", type: "bytes32" },
  ],
};

describe("AgentEscrowHSK", function () {
  let escrow, mockToken;
  let client, agent, arbiter, relayer;
  let chainId;

  beforeEach(async function () {
    [client, agent, arbiter, relayer] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;
    const Escrow = await ethers.getContractFactory("AgentEscrowHSK");
    escrow = await Escrow.deploy();
    await escrow.waitForDeployment();
    const Mock = await ethers.getContractFactory("MockERC20");
    mockToken = await Mock.deploy("Demo USD", "dUSD", 6);
    await mockToken.waitForDeployment();
    await mockToken.mint(client.address, 10_000_000_000n); // 10,000 dUSD (6dp)
  });

  // Must match the contract: keccak256(abi.encode(milestoneAmounts)).
  function milestonesHash(amounts) {
    return ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ["uint256[]"],
        [amounts.map((a) => BigInt(a))]
      )
    );
  }

  async function signMandate(signer, m) {
    return signer.signTypedData(
      mandateDomain(chainId, await escrow.getAddress()),
      MANDATE_TYPES,
      m
    );
  }

  async function makeMandate(overrides = {}) {
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    const base = {
      payer: client.address,
      payee: agent.address,
      token: NATIVE,
      totalAmount: ethers.parseEther("3"),
      taskId: ethers.keccak256(ethers.toUtf8Bytes("task-001")),
      nonce: 1,
      expiry: now + 3600,
      deadline: now + 7 * DAY,
      milestonesHash: milestonesHash([
        ethers.parseEther("1"),
        ethers.parseEther("2"),
      ]),
    };
    return { ...base, ...overrides };
  }

  describe("direct creation (native HSK)", function () {
    it("creates an escrow and emits EscrowCreated", async function () {
      const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];
      const taskId = ethers.keccak256(ethers.toUtf8Bytes("task-001"));
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await expect(
        escrow
          .connect(client)
          .createEscrowDirect(
            agent.address,
            NATIVE,
            taskId,
            amounts,
            now + 7 * DAY,
            arbiter.address,
            { value: ethers.parseEther("3") }
          )
      )
        .to.emit(escrow, "EscrowCreated")
        .withArgs(0, taskId, client.address, agent.address, NATIVE, ethers.parseEther("3"), ethers.ZeroHash);

      const e = await escrow.escrows(0);
      expect(e.client).to.equal(client.address);
      expect(e.agent).to.equal(agent.address);
      expect(e.totalAmount).to.equal(ethers.parseEther("3"));
      expect(await escrow.escrowCount()).to.equal(1);
      const ms = await escrow.milestonesOf(0);
      expect(ms.length).to.equal(2);
      expect(ms[0].status).to.equal(0n); // Funded
    });

    it("rejects wrong funding amount", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await expect(
        escrow
          .connect(client)
          .createEscrowDirect(agent.address, NATIVE, ethers.ZeroHash, [ethers.parseEther("1")], now + DAY, arbiter.address, {
            value: ethers.parseEther("2"),
          })
      ).to.be.revertedWithCustomError(escrow, "MilestonesMismatch");
    });
  });

  describe("mandate creation", function () {
    it("accepts a valid EIP-712 mandate, submitted by a relayer (ERC-20)", async function () {
      const amounts = [1_000_000n, 2_000_000n]; // 1 + 2 dUSD
      const m = await makeMandate({
        token: await mockToken.getAddress(),
        totalAmount: 3_000_000n,
        milestonesHash: milestonesHash(amounts),
      });
      const sig = await signMandate(client, m);
      await mockToken
        .connect(client)
        .approve(await escrow.getAddress(), 3_000_000n);

      // The agent submits the client's signed mandate — client pays no gas.
      const expectedDigest = ethers.TypedDataEncoder.hash(
        mandateDomain(chainId, await escrow.getAddress()),
        MANDATE_TYPES,
        m
      );
      await expect(
        escrow
          .connect(relayer)
          .createEscrowFromMandate(m, sig, amounts, arbiter.address)
      )
        .to.emit(escrow, "EscrowCreated")
        .withArgs(0, m.taskId, client.address, agent.address, await mockToken.getAddress(), 3_000_000n, expectedDigest);

      expect(await mockToken.balanceOf(await escrow.getAddress())).to.equal(3_000_000n);
      expect(await escrow.usedNonces(client.address, 1)).to.equal(true);
    });

    it("accepts a valid mandate for native HSK when the payer submits it", async function () {
      const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];
      const m = await makeMandate({ milestonesHash: milestonesHash(amounts) });
      const sig = await signMandate(client, m);
      await expect(
        escrow
          .connect(client)
          .createEscrowFromMandate(m, sig, amounts, arbiter.address, { value: ethers.parseEther("3") })
      ).to.emit(escrow, "EscrowCreated");
    });

    it("rejects a mandate signed by the wrong account", async function () {
      const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];
      const m = await makeMandate({ milestonesHash: milestonesHash(amounts) });
      const sig = await signMandate(agent, m); // agent signs instead of client
      await expect(
        escrow
          .connect(client)
          .createEscrowFromMandate(m, sig, amounts, arbiter.address, { value: ethers.parseEther("3") })
      ).to.be.revertedWithCustomError(escrow, "InvalidMandate");
    });

    it("rejects an expired mandate", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      const amounts = [ethers.parseEther("1")];
      const m = await makeMandate({
        totalAmount: ethers.parseEther("1"),
        expiry: now - 10,
        milestonesHash: milestonesHash(amounts),
      });
      const sig = await signMandate(client, m);
      await expect(
        escrow
          .connect(client)
          .createEscrowFromMandate(m, sig, amounts, arbiter.address, { value: ethers.parseEther("1") })
      ).to.be.revertedWithCustomError(escrow, "ExpiredMandate");
    });

    it("rejects a reused nonce", async function () {
      const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];
      const m = await makeMandate({ milestonesHash: milestonesHash(amounts) });
      const sig = await signMandate(client, m);
      await escrow
        .connect(client)
        .createEscrowFromMandate(m, sig, amounts, arbiter.address, { value: ethers.parseEther("3") });
      await expect(
        escrow
          .connect(client)
          .createEscrowFromMandate(m, sig, amounts, arbiter.address, { value: ethers.parseEther("3") })
      ).to.be.revertedWithCustomError(escrow, "NonceAlreadyUsed");
    });

    it("rejects milestone amounts that do not match the mandate hash", async function () {
      const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];
      const m = await makeMandate({ milestonesHash: milestonesHash(amounts) });
      const sig = await signMandate(client, m);
      const wrong = [ethers.parseEther("3")];
      await expect(
        escrow
          .connect(client)
          .createEscrowFromMandate(m, sig, wrong, arbiter.address, { value: ethers.parseEther("3") })
      ).to.be.revertedWithCustomError(escrow, "MilestonesMismatch");
    });
  });

  describe("happy path (native HSK)", function () {
    let escrowId;
    const amounts = [ethers.parseEther("1"), ethers.parseEther("2")];

    beforeEach(async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          NATIVE,
          ethers.keccak256(ethers.toUtf8Bytes("task-001")),
          amounts,
          now + 7 * DAY,
          arbiter.address,
          { value: ethers.parseEther("3") }
        );
      escrowId = 0;
    });

    it("deliver -> client releases -> agent is paid", async function () {
      const delivery = ethers.keccak256(ethers.toUtf8Bytes("delivery-1"));
      await expect(escrow.connect(agent).submitDelivery(escrowId, 0, delivery))
        .to.emit(escrow, "DeliverySubmitted")
        .withArgs(escrowId, 0, delivery, agent.address);

      const before = await ethers.provider.getBalance(agent.address);
      const tx = await escrow.connect(client).releaseMilestone(escrowId, 0);
      const receipt = await tx.wait();
      const gasUsed = receipt.gasUsed * receipt.gasPrice;
      // releaseMilestone is called by the client, so the agent pays no gas here
      const after = await ethers.provider.getBalance(agent.address);
      expect(after - before).to.equal(ethers.parseEther("1"));
      void gasUsed;

      const ms = await escrow.milestonesOf(escrowId);
      expect(ms[0].status).to.equal(2n); // Released
    });

    it("only the agent can submit delivery; only the client can release", async function () {
      const delivery = ethers.keccak256(ethers.toUtf8Bytes("d"));
      await expect(
        escrow.connect(client).submitDelivery(escrowId, 0, delivery)
      ).to.be.revertedWithCustomError(escrow, "NotAgent");
      await expect(
        escrow.connect(agent).releaseMilestone(escrowId, 0)
      ).to.be.revertedWithCustomError(escrow, "NotClient");
    });

    it("double release is rejected", async function () {
      await escrow
        .connect(agent)
        .submitDelivery(escrowId, 0, ethers.keccak256(ethers.toUtf8Bytes("d")));
      await escrow.connect(client).releaseMilestone(escrowId, 0);
      await expect(
        escrow.connect(client).releaseMilestone(escrowId, 0)
      ).to.be.revertedWithCustomError(escrow, "WrongStatus");
    });
  });

  describe("timeout release", function () {
    it("agent claims after the review period when the client is silent", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          NATIVE,
          ethers.keccak256(ethers.toUtf8Bytes("t")),
          [ethers.parseEther("1")],
          now + 30 * DAY,
          arbiter.address,
          { value: ethers.parseEther("1") }
        );
      await escrow
        .connect(agent)
        .submitDelivery(0, 0, ethers.keccak256(ethers.toUtf8Bytes("d")));
      // Too early: must fail.
      await expect(
        escrow.connect(agent).claimTimeoutRelease(0, 0)
      ).to.be.revertedWithCustomError(escrow, "ReviewPeriodNotOver");
      // 3 days + 1 second later: succeeds.
      await ethers.provider.send("evm_increaseTime", [3 * DAY + 1]);
      await ethers.provider.send("evm_mine", []);
      const before = await ethers.provider.getBalance(agent.address);
      await escrow.connect(agent).claimTimeoutRelease(0, 0);
      const after = await ethers.provider.getBalance(agent.address);
      expect(after).to.be.greaterThan(before);
    });
  });

  describe("cancel before delivery", function () {
    it("client refunds an undelivered milestone", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          NATIVE,
          ethers.keccak256(ethers.toUtf8Bytes("c")),
          [ethers.parseEther("1")],
          now + 7 * DAY,
          arbiter.address,
          { value: ethers.parseEther("1") }
        );
      const before = await ethers.provider.getBalance(await escrow.getAddress());
      await expect(escrow.connect(client).cancelMilestone(0, 0)).to.emit(
        escrow,
        "MilestoneCancelled"
      );
      const after = await ethers.provider.getBalance(await escrow.getAddress());
      expect(before - after).to.equal(ethers.parseEther("1"));
    });
  });

  describe("disputes", function () {
    beforeEach(async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          NATIVE,
          ethers.keccak256(ethers.toUtf8Bytes("d")),
          [ethers.parseEther("1")],
          now + 30 * DAY,
          arbiter.address,
          { value: ethers.parseEther("1") }
        );
      await escrow
        .connect(agent)
        .submitDelivery(0, 0, ethers.keccak256(ethers.toUtf8Bytes("d")));
    });

    it("arbiter resolves for the agent", async function () {
      await escrow.connect(client).raiseDispute(0, 0);
      const before = await ethers.provider.getBalance(agent.address);
      await escrow.connect(arbiter).resolveDispute(0, 0, true);
      const after = await ethers.provider.getBalance(agent.address);
      expect(after - before).to.equal(ethers.parseEther("1"));
      expect((await escrow.milestonesOf(0))[0].status).to.equal(2n);
    });

    it("arbiter resolves for the client (refund)", async function () {
      await escrow.connect(agent).raiseDispute(0, 0); // agent may dispute too
      await escrow.connect(arbiter).resolveDispute(0, 0, false);
      expect((await escrow.milestonesOf(0))[0].status).to.equal(3n);
      expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(0);
    });

    it("only the arbiter can resolve", async function () {
      await escrow.connect(client).raiseDispute(0, 0);
      await expect(
        escrow.connect(client).resolveDispute(0, 0, true)
      ).to.be.revertedWithCustomError(escrow, "NotArbiter");
    });

    it("unresolved dispute refunds the client after the dispute window", async function () {
      await escrow.connect(client).raiseDispute(0, 0);
      await expect(
        escrow.connect(relayer).resolveDisputeTimeout(0, 0)
      ).to.be.revertedWithCustomError(escrow, "DisputeWindowNotOver");
      await ethers.provider.send("evm_increaseTime", [7 * DAY + 1]);
      await ethers.provider.send("evm_mine", []);
      await escrow.connect(relayer).resolveDisputeTimeout(0, 0);
      expect((await escrow.milestonesOf(0))[0].status).to.equal(3n);
      expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(0);
    });
  });

  describe("ERC-20 happy path", function () {
    it("deliver -> release pays the agent in dUSD", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      const tokenAddr = await mockToken.getAddress();
      await mockToken.connect(client).approve(await escrow.getAddress(), 2_000_000n);
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          tokenAddr,
          ethers.keccak256(ethers.toUtf8Bytes("erc20")),
          [1_000_000n, 1_000_000n],
          now + 7 * DAY,
          arbiter.address
        );
      await escrow
        .connect(agent)
        .submitDelivery(0, 1, ethers.keccak256(ethers.toUtf8Bytes("d2")));
      await escrow.connect(client).releaseMilestone(0, 1);
      expect(await mockToken.balanceOf(agent.address)).to.equal(1_000_000n);
      expect(await mockToken.balanceOf(await escrow.getAddress())).to.equal(1_000_000n);
    });
  });

  describe("delivery after deadline", function () {
    it("agent cannot deliver after the deadline", async function () {
      const now = (await ethers.provider.getBlock("latest")).timestamp;
      await escrow
        .connect(client)
        .createEscrowDirect(
          agent.address,
          NATIVE,
          ethers.keccak256(ethers.toUtf8Bytes("late")),
          [ethers.parseEther("1")],
          now + DAY,
          arbiter.address,
          { value: ethers.parseEther("1") }
        );
      await ethers.provider.send("evm_increaseTime", [2 * DAY]);
      await ethers.provider.send("evm_mine", []);
      await expect(
        escrow
          .connect(agent)
          .submitDelivery(0, 0, ethers.keccak256(ethers.toUtf8Bytes("d")))
      ).to.be.revertedWithCustomError(escrow, "PastDeadline");
    });
  });
});
