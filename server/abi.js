// Minimal ABIs (human-readable fragments) — no build artifacts needed at runtime.
const ESCROW_ABI = [
  "function createEscrowFromMandate(tuple(address payer,address payee,address token,uint256 totalAmount,bytes32 taskId,uint256 nonce,uint256 expiry,uint256 deadline,bytes32 milestonesHash) m, bytes signature, uint256[] milestoneAmounts, address arbiter) payable returns (uint256)",
  "function createEscrowDirect(address agent, address token, bytes32 taskId, uint256[] milestoneAmounts, uint256 deadline, address arbiter) payable returns (uint256)",
  "function submitDelivery(uint256 escrowId, uint256 milestoneIndex, bytes32 deliveryHash)",
  "function releaseMilestone(uint256 escrowId, uint256 milestoneIndex)",
  "function claimTimeoutRelease(uint256 escrowId, uint256 milestoneIndex)",
  "function cancelMilestone(uint256 escrowId, uint256 milestoneIndex)",
  "function raiseDispute(uint256 escrowId, uint256 milestoneIndex)",
  "function resolveDispute(uint256 escrowId, uint256 milestoneIndex, bool releaseToAgent)",
  "function resolveDisputeTimeout(uint256 escrowId, uint256 milestoneIndex)",
  "function escrowCount() view returns (uint256)",
  "function escrows(uint256) view returns (address client, address agent, address token, uint256 totalAmount, bytes32 taskId, bytes32 mandateHash, address arbiter, uint256 deadline, uint256 createdAt)",
  "function milestonesOf(uint256) view returns (tuple(uint256 amount, uint8 status, uint256 deliveredAt, uint256 disputeRaisedAt, bytes32 deliveryHash)[])",
  "function usedNonces(address,uint256) view returns (bool)",
  "function mandateDigest(tuple(address payer,address payee,address token,uint256 totalAmount,bytes32 taskId,uint256 nonce,uint256 expiry,uint256 deadline,bytes32 milestonesHash) m) view returns (bytes32)",
  "function REVIEW_PERIOD() view returns (uint256)",
  "function DISPUTE_WINDOW() view returns (uint256)",
  "event EscrowCreated(uint256 indexed escrowId, bytes32 indexed taskId, address indexed client, address agent, address token, uint256 totalAmount, bytes32 mandateHash)",
  "event DeliverySubmitted(uint256 indexed escrowId, uint256 indexed milestoneIndex, bytes32 deliveryHash, address indexed agent)",
  "event MilestoneReleased(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed agent, uint256 amount, bytes32 deliveryHash)",
  "event MilestoneRefunded(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed client, uint256 amount, string reason)",
  "event DisputeRaised(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed raisedBy)",
  "event DisputeResolved(uint256 indexed escrowId, uint256 indexed milestoneIndex, bool releasedToAgent, address indexed resolvedBy)",
];

const ERC20_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function mint(address to, uint256 amount)",
];

module.exports = { ESCROW_ABI, ERC20_ABI };
