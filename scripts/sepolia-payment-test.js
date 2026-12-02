// Payment-testing run on Ethereum Sepolia with Circle's official test USDC,
// per the HSK Chain hackathon organizer's guidance (2 Dec 2026): "Claim USDC
// for Payment Testing: use Circle's official USDC on Ethereum Sepolia
// Testnet" (https://faucet.circle.com/).
//
// What it does, end to end on Sepolia (chain 11155111):
//   1. Deploys AgentEscrowHSK (same contract as the HSK testnet deployment).
//   2. Client escrows 3 test USDC across 2 milestones (1 + 2 USDC).
//   3. Agent submits a delivery proof per milestone; client releases both.
//   4. Verifies the agent received exactly 3 USDC and prints every tx hash
//      with an Etherscan link, then writes deployments/sepolia.json.
//
// Prerequisites (all free, testnet only):
//   - Sepolia ETH for gas on the deployer key (Google Cloud Web3 faucet).
//   - Test USDC on the client key (Circle faucet, 20 USDC per claim).
// Keys come from .env: DEPLOYER_PRIVATE_KEY, CLIENT_PRIVATE_KEY,
// AGENT_PRIVATE_KEY (throwaway test keys — never mainnet keys).
//
// Usage: npx hardhat run scripts/sepolia-payment-test.js --network sepolia
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { produceDelivery } = require("../server/worker");

const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"; // Circle USDC, Ethereum Sepolia
const EXPLORER = "https://sepolia.etherscan.io";
const MILESTONES = [1_000_000n, 2_000_000n]; // 1 + 2 USDC (6 decimals)
const TOTAL = MILESTONES.reduce((a, b) => a + b, 0n);

function fmtUsdc(v) {
  return (Number(v) / 1e6).toFixed(2);
}

async function main() {
  const { ethers } = hre;
  const net = await ethers.provider.getNetwork();
  if (Number(net.chainId) !== 11155111) {
    throw new Error(`Expected Sepolia (11155111), got chain ${net.chainId}`);
  }
  const [deployer, client, agent] = await ethers.getSigners();
  if (!client || !agent) {
    throw new Error("Need DEPLOYER_PRIVATE_KEY, CLIENT_PRIVATE_KEY and AGENT_PRIVATE_KEY in .env");
  }
  console.log(`deployer ${deployer.address}`);
  console.log(`client   ${client.address}`);
  console.log(`agent    ${agent.address}`);

  const usdc = await ethers.getContractAt(
    ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"],
    USDC
  );
  const clientUsdc = await usdc.balanceOf(client.address);
  console.log(`client USDC balance: ${fmtUsdc(clientUsdc)} USDC`);
  if (clientUsdc < TOTAL) {
    throw new Error(
      `Client holds ${fmtUsdc(clientUsdc)} USDC, needs ${fmtUsdc(TOTAL)}. Claim from https://faucet.circle.com/ (Ethereum Sepolia, USDC).`
    );
  }

  // Top up gas for client + agent from the deployer if they are short.
  for (const who of [client, agent]) {
    const bal = await ethers.provider.getBalance(who.address);
    if (bal < ethers.parseEther("0.005")) {
      console.log(`topping up ${who.address} with 0.01 Sepolia ETH for gas...`);
      const t = await deployer.sendTransaction({ to: who.address, value: ethers.parseEther("0.01") });
      await t.wait();
      console.log(`  ${EXPLORER}/tx/${t.hash}`);
    }
  }

  console.log("\n[1/6] deploying AgentEscrowHSK to Sepolia...");
  const Escrow = await ethers.getContractFactory("AgentEscrowHSK");
  const escrow = await Escrow.deploy();
  await escrow.waitForDeployment();
  const escrowAddr = await escrow.getAddress();
  const deployTx = escrow.deploymentTransaction().hash;
  console.log(`  escrow ${escrowAddr}`);
  console.log(`  ${EXPLORER}/tx/${deployTx}`);

  const taskId = ethers.keccak256(ethers.toUtf8Bytes(`sepolia-payment-test-${Date.now()}`));
  const deadline = Math.floor(Date.now() / 1000) + 7 * 86400;
  const txs = { deploy: deployTx };

  console.log("\n[2/6] client approves 3 USDC to the escrow...");
  const apTx = await usdc.connect(client).approve(escrowAddr, TOTAL);
  await apTx.wait();
  txs.approve = apTx.hash;
  console.log(`  ${EXPLORER}/tx/${apTx.hash}`);

  console.log("\n[3/6] client creates escrow (3 USDC, milestones 1 + 2)...");
  const crTx = await escrow
    .connect(client)
    .createEscrowDirect(agent.address, USDC, taskId, MILESTONES, deadline, client.address);
  await crTx.wait();
  const escrowId = Number(await escrow.escrowCount()) - 1;
  txs.createEscrow = crTx.hash;
  console.log(`  escrow #${escrowId} ${EXPLORER}/tx/${crTx.hash}`);

  const agentBefore = await usdc.balanceOf(agent.address);
  const labels = ["Draft brief", "Final brief"];
  for (let i = 0; i < MILESTONES.length; i++) {
    console.log(`\n[${4 + i}/6] agent delivers milestone ${i + 1} (${labels[i]}), client releases ${fmtUsdc(MILESTONES[i])} USDC...`);
    const task = {
      id: taskId,
      title: "Write a 1-page market brief on HSK Chain DeFi",
      brief: "Sepolia USDC payment test for the HSK Chain Horizon Hackathon (Track B).",
      agent: agent.address,
      client: client.address,
      tokenSymbol: "USDC",
      milestones: [{ label: labels[i], amount: MILESTONES[i].toString() }],
    };
    const delivery = produceDelivery(task, 0);
    const dTx = await escrow.connect(agent).submitDelivery(escrowId, i, delivery.contentHash);
    await dTx.wait();
    txs[`deliver${i + 1}`] = dTx.hash;
    console.log(`  delivery ${EXPLORER}/tx/${dTx.hash}`);
    const rTx = await escrow.connect(client).releaseMilestone(escrowId, i);
    await rTx.wait();
    txs[`release${i + 1}`] = rTx.hash;
    console.log(`  release  ${EXPLORER}/tx/${rTx.hash}`);
  }

  // Public RPC nodes can lag a block or two behind the release receipts,
  // so poll the balance until it settles instead of reading it once.
  let agentAfter = await usdc.balanceOf(agent.address);
  for (let i = 0; i < 10 && agentAfter - agentBefore !== TOTAL; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    agentAfter = await usdc.balanceOf(agent.address);
  }
  const received = agentAfter - agentBefore;
  console.log(`\nagent received ${fmtUsdc(received)} USDC (expected ${fmtUsdc(TOTAL)})`);
  if (received !== TOTAL) throw new Error("Agent USDC delta does not match escrow total");

  const ms = await escrow.milestonesOf(escrowId);
  const names = ["Funded", "Delivered", "Released", "Refunded", "Disputed"];
  ms.forEach((m, i) =>
    console.log(`  milestone ${i + 1}: ${names[Number(m.status)]} ${fmtUsdc(m.amount)} USDC`)
  );

  const record = {
    network: "ethereum-sepolia",
    chainId: 11155111,
    escrow: escrowAddr,
    usdc: USDC,
    escrowId,
    taskId,
    milestonesUsdc: MILESTONES.map(fmtUsdc),
    agentReceivedUsdc: fmtUsdc(received),
    txs,
    explorer: EXPLORER,
    ranAt: new Date().toISOString(),
  };
  const out = path.join(__dirname, "..", "deployments", "sepolia.json");
  fs.writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  console.log(`\nSEPOLIA PAYMENT TEST OK — wrote ${out}`);
  console.log(`${EXPLORER}/address/${escrowAddr}`);
}

main().catch((err) => {
  console.error("SEPOLIA PAYMENT TEST FAILED:", err.message || err);
  process.exit(1);
});
