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
      // Mainnet deploy is Step 4 and needs the USER's wallet — never deploy
      // from an agent key. Accounts are only read from env when explicitly set.
      accounts: process.env.MAINNET_PRIVATE_KEY
        ? [process.env.MAINNET_PRIVATE_KEY]
        : [],
    },
  },
};
