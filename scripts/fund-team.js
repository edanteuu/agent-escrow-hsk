// After the faucet claim (0.1 HSK to the deployer — the faucet button says
// "1 HSK" but the drip is actually 0.1 HSK, verified on-chain 29 Nov 2026),
// split testnet HSK to the agent (gas for deliveries) and the client
// (escrow funding + gas). Deployer keeps the rest for deploy gas.
//
// Usage: node scripts/fund-team.js
require("dotenv").config();
const { ethers } = require("ethers");

const RPC_URL = process.env.RPC_URL || "https://testnet.hsk.xyz";
const EXPLORER = "https://testnet-explorer.hskchain.net";

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const deployer = new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider);
  const agent = new ethers.Wallet(process.env.AGENT_PRIVATE_KEY, provider);
  const client = new ethers.Wallet(process.env.CLIENT_PRIVATE_KEY, provider);
  console.log(`deployer ${deployer.address} balance ${ethers.formatEther(await provider.getBalance(deployer.address))} HSK`);

  for (const [who, to, amount] of [
    ["agent", agent.address, "0.02"],
    ["client", client.address, "0.06"],
  ]) {
    const tx = await deployer.sendTransaction({ to, value: ethers.parseEther(amount) });
    await tx.wait();
    console.log(`sent ${amount} HSK to ${who} ${to} — ${EXPLORER}/tx/${tx.hash}`);
  }
  console.log("Team funded.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
