// Deploys AgentEscrowHSK to HSK Chain MAINNET (chain 177) only.
// No demo token: on mainnet the escrow takes native HSK or real ERC-20s
// (USDC.e / USDT) with no code change.
//
// Usage (on the PC that holds the wallet key in .env):
//   npx hardhat run scripts/deploy-mainnet.js --network hskMainnet
//
// Signer: MAINNET_PRIVATE_KEY if set, otherwise AGENT_PRIVATE_KEY
// (the user's MetaMask "Agent" account). The deploy wallet must hold
// a little mainnet HSK first (deploy costs ~0.002 HSK at ~500 gwei;
// top up at least 0.05 HSK to be safe).
//
// Writes deployments/mainnet.json and prints the line to add to the
// DoraHacks Build description.
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

const MIN_BALANCE = hre.ethers.parseEther("0.01"); // abort below this

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (network.chainId !== 177n) {
    throw new Error(
      `Refusing to deploy: expected HSK Chain mainnet (chain 177), got chain ${network.chainId}. ` +
        `Run with --network hskMainnet.`
    );
  }

  const [deployer] = await hre.ethers.getSigners();
  if (!deployer) {
    throw new Error(
      "No signer. Set AGENT_PRIVATE_KEY (or MAINNET_PRIVATE_KEY) in .env first."
    );
  }

  const balance = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`Deploying to HSK Chain mainnet (chain 177) from ${deployer.address}`);
  console.log(`Balance: ${hre.ethers.formatEther(balance)} HSK`);
  if (balance < MIN_BALANCE) {
    throw new Error(
      `Balance too low: ${hre.ethers.formatEther(balance)} HSK. ` +
        `Top up at least 0.05 HSK to ${deployer.address} on HSK Chain mainnet, then run again.`
    );
  }

  const Escrow = await hre.ethers.getContractFactory("AgentEscrowHSK");
  const escrow = await Escrow.deploy();
  await escrow.waitForDeployment();
  const escrowAddress = await escrow.getAddress();
  const deployTx = escrow.deploymentTransaction();
  console.log(`AgentEscrowHSK deployed: ${escrowAddress}`);
  console.log(`Deploy tx: ${deployTx.hash}`);
  console.log(`Explorer: https://hsk.blockscout.com/address/${escrowAddress}`);

  const after = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`Balance after deploy: ${hre.ethers.formatEther(after)} HSK`);

  const out = {
    network: "mainnet",
    chainId: 177,
    escrow: escrowAddress,
    deployer: deployer.address,
    deployTx: deployTx.hash,
    deployedAt: new Date().toISOString(),
    explorer: "https://hsk.blockscout.com",
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "mainnet.json"), JSON.stringify(out, null, 2));
  console.log(`Saved deployments/mainnet.json`);
  console.log(JSON.stringify(out, null, 2));
  console.log("");
  console.log("Add this line to the DoraHacks Build description (Tech stack section):");
  console.log(
    `- Deployed on HSK Chain mainnet (chain 177): escrow ${escrowAddress} — https://hsk.blockscout.com/address/${escrowAddress}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
