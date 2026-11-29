// Deploys AgentEscrowHSK (+ a demo stablecoin for the ERC-20 path) and
// records the addresses in deployments/<network>.json.
//
// Usage:
//   npx hardhat run scripts/deploy.js --network hskTestnet
// Requires DEPLOYER_PRIVATE_KEY in .env (testnet HSK from the faucet:
// https://faucet.hsk.xyz — 0.1 HSK per address per 24h).
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const network = await hre.ethers.provider.getNetwork();
  console.log(`Deploying to chain ${network.chainId} from ${deployer.address}`);
  console.log(`Balance: ${hre.ethers.formatEther(await hre.ethers.provider.getBalance(deployer.address))} HSK`);

  const Escrow = await hre.ethers.getContractFactory("AgentEscrowHSK");
  const escrow = await Escrow.deploy();
  await escrow.waitForDeployment();
  const escrowAddress = await escrow.getAddress();
  console.log(`AgentEscrowHSK deployed: ${escrowAddress}`);

  const Mock = await hre.ethers.getContractFactory("MockERC20");
  const mock = await Mock.deploy("Demo USD", "dUSD", 6);
  await mock.waitForDeployment();
  const mockAddress = await mock.getAddress();
  await (await mock.mint(deployer.address, 10_000_000_000n)).wait(); // 10,000 dUSD
  console.log(`MockERC20 (dUSD) deployed: ${mockAddress} (10,000 minted to deployer)`);

  const name = network.chainId === 177n ? "mainnet" : network.chainId === 133n ? "testnet" : `chain-${network.chainId}`;
  const out = {
    network: name,
    chainId: Number(network.chainId),
    escrow: escrowAddress,
    mockToken: mockAddress,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    explorer:
      network.chainId === 177n
        ? "https://hsk.blockscout.com"
        : "https://testnet-explorer.hskchain.net",
  };
  const dir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(out, null, 2));
  console.log(`Saved deployments/${name}.json`);
  console.log(JSON.stringify(out, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
