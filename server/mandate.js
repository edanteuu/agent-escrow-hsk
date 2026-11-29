// EIP-712 Payment Mandate helpers.
// The mandate shape mirrors HSP's Payment Mandate (payer, payee, token,
// amount, taskId, nonce, expiry) so the HSP Gateway can take over
// verification without changing the format — see hsp-gateway.js.
const { ethers } = require("ethers");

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

function domain(chainId, verifyingContract) {
  return { name: "AgentEscrowHSK", version: "1", chainId, verifyingContract };
}

function milestonesHash(amounts) {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["uint256[]"],
      [amounts.map((a) => BigInt(a))]
    )
  );
}

function buildMandate({
  payer,
  payee,
  token,
  totalAmount,
  taskId,
  nonce,
  expiry,
  deadline,
  milestoneAmounts,
}) {
  // uint fields are strings so the mandate is JSON-safe (stored + sent to the
  // frontend); ethers accepts numeric strings for uint256 everywhere.
  return {
    payer,
    payee,
    token,
    totalAmount: BigInt(totalAmount).toString(),
    taskId,
    nonce: BigInt(nonce).toString(),
    expiry: BigInt(expiry).toString(),
    deadline: BigInt(deadline).toString(),
    milestonesHash: milestonesHash(milestoneAmounts),
  };
}

function mandateDigest(mandate, chainId, verifyingContract) {
  return ethers.TypedDataEncoder.hash(
    domain(chainId, verifyingContract),
    MANDATE_TYPES,
    mandate
  );
}

/** Recover the signer of a mandate. Returns the address (throws on bad sig). */
function verifyMandateSignature(mandate, signature, chainId, verifyingContract) {
  return ethers.verifyTypedData(
    domain(chainId, verifyingContract),
    MANDATE_TYPES,
    mandate,
    signature
  );
}

module.exports = {
  MANDATE_TYPES,
  domain,
  milestonesHash,
  buildMandate,
  mandateDigest,
  verifyMandateSignature,
};
