// End-to-end lifecycle check on HSK testnet (or mainnet — do NOT run on
// mainnet with real funds; this is a testnet script).
//
// Usage:
//   CLIENT_PRIVATE_KEY=0x... AGENT_PRIVATE_KEY=0x... node scripts/e2e.js
// Requires deployments/testnet.json (from scripts/deploy.js) and testnet HSK
// on both keys (faucet: https://faucet.hsk.xyz, 1 HSK per address per 24h).
//
// Flow: client creates escrow (2 milestones, native HSK) -> agent submits
// delivery proof -> client releases milestone 1 -> prints tx hashes + links.
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const { ESCROW_ABI, ERC20_ABI } = require("../server/abi");
const { produceDelivery } = require("../server/worker");

const RPC_URL = process.env.RPC_URL || "https://testnet.hsk.xyz";
const CHAIN_ID = Number(process.env.CHAIN_ID || 133);
const EXPLORER = "https://testnet-explorer.hskchain.net";
const NATIVE = ethers.ZeroAddress;

async function main() {
  const dep = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "deployments", "testnet.json"), "utf8")
  );
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const client = new ethers.Wallet(process.env.CLIENT_PRIVATE_KEY, provider);
  const agent = new ethers.Wallet(process.env.AGENT_PRIVATE_KEY, provider);
  const escrow = new ethers.Contract(dep.escrow, ESCROW_ABI, provider);
  console.log(`chain ${CHAIN_ID} escrow ${dep.escrow}`);
  console.log(`client ${client.address} balance ${ethers.formatEther(await provider.getBalance(client.address))} HSK`);
  console.log(`agent  ${agent.address} balance ${ethers.formatEther(await provider.getBalance(agent.address))} HSK`);

  const amounts = [ethers.parseEther("0.01"), ethers.parseEther("0.02")];
  const taskId = ethers.keccak256(ethers.toUtf8Bytes(`e2e-${Date.now()}`));
  const deadline = Math.floor(Date.now() / 1000) + 7 * 86400;

  console.log("\n[1/4] client creates escrow (0.03 HSK, 2 milestones)...");
  const tx1 = await escrow
    .connect(client)
    .createEscrowDirect(agent.address, NATIVE, taskId, amounts, deadline, client.address, {
      value: ethers.parseEther("0.03"),
    });
  const r1 = await tx1.wait();
  const escrowId = Number(await escrow.escrowCount()) - 1;
  console.log(`  escrow #${escrowId} tx ${r1.hash}`);
  console.log(`  ${EXPLORER}/tx/${r1.hash}`);

  console.log("\n[2/4] agent submits delivery proof for milestone 1...");
  const task = {
    id: taskId,
    title: "E2E test task",
    brief: "End-to-end lifecycle check on HSK testnet.",
    agent: agent.address,
    client: client.address,
    tokenSymbol: "HSK",
    milestones: [{ label: "Milestone 1", amount: amounts[0].toString() }],
  };
  const delivery = produceDelivery(task, 0);
  const tx2 = await escrow.connect(agent).submitDelivery(escrowId, 0, delivery.contentHash);
  const r2 = await tx2.wait();
  console.log(`  deliveryHash ${delivery.contentHash} tx ${r2.hash}`);
  console.log(`  ${EXPLORER}/tx/${r2.hash}`);

  console.log("\n[3/4] client releases milestone 1 (0.01 HSK to agent)...");
  const agentBefore = await provider.getBalance(agent.address);
  const tx3 = await escrow.connect(client).releaseMilestone(escrowId, 0);
  const r3 = await tx3.wait();
  const agentAfter = await provider.getBalance(agent.address);
  console.log(`  agent received ${ethers.formatEther(agentAfter - agentBefore)} HSK (gas excluded from agent side) tx ${r3.hash}`);
  console.log(`  ${EXPLORER}/tx/${r3.hash}`);

  console.log("\n[4/4] on-chain state check...");
  const ms = await escrow.milestonesOf(escrowId);
  const names = ["Funded", "Delivered", "Released", "Refunded", "Disputed"];
  ms.forEach((m, i) =>
    console.log(`  milestone ${i + 1}: ${names[Number(m.status)]} amount ${ethers.formatEther(m.amount)} HSK`)
  );
  console.log(`\nE2E OK — escrow ${dep.escrow} #${escrowId} on HSK testnet.`);
  console.log(`${EXPLORER}/address/${dep.escrow}`);
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
