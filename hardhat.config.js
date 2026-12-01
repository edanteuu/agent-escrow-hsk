require("dotenv").config();
require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: "0.8.24",
  networks: {
    hardhat: {},
    hskTestnet: {
      url: process.env.RPC_URL || "https://testnet.hsk.xyz",
      chainId: 133,
      accounts: process.env.DEPLOYER_PRIVATE_KEY
        ? [process.env.DEPLOYER_PRIVATE_KEY]
        : [],
    },
    hskMainnet: {
      url: "https://mainnet.hsk.xyz",
      chainId: 177,
      // Mainnet deploy runs on the USER's PC with the user's own wallet key
      // from .env — never an agent-side key. MAINNET_PRIVATE_KEY wins when
      // set; otherwise the user's MetaMask "Agent" account key
      // (AGENT_PRIVATE_KEY, already in .env for the demo server) is used.
      accounts: process.env.MAINNET_PRIVATE_KEY
        ? [process.env.MAINNET_PRIVATE_KEY]
        : process.env.AGENT_PRIVATE_KEY
          ? [process.env.AGENT_PRIVATE_KEY]
          : [],
    },
  },
};
