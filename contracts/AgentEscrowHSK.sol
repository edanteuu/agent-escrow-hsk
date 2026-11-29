// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title AgentEscrowHSK — milestone escrow for agent work on HSK Chain
/// @notice Track B (Agent Payments & A2A Settlement) of the HSK Chain Horizon
/// Hackathon Seoul. A client hires an AI agent for a task split into
/// milestones. The client funds the escrow up front; the agent submits a
/// delivery proof (hash) per milestone; the client releases that milestone's
/// payment after verifying the delivery. If the client goes silent, the agent
/// can claim a timeout release after the review period. Disputes go to a
/// designated arbiter (defaults to the client); an unresolved dispute refunds
/// the client after the dispute window. Every transition emits an event — the
/// on-chain receipt trail.
///
/// @dev Payment is native HSK (token == address(0)) or any ERC-20 (e.g. the
/// bridged USDC.e on HSK mainnet). The escrow is created from an EIP-712
/// signed Payment Mandate — the same mandate shape HSP (HashKey Settlement
/// Platform) uses: payer, payee, token, amount, taskId, nonce, expiry.
/// HSP itself has no publicly reachable API endpoint as of 29 Nov 2026 (see
/// README "HSP status"), so the mandate is verified on-chain here and the
/// HSP Gateway call is a documented stub in the server. When HSP access is
/// granted, the Gateway replaces the on-chain verify step; the escrow and
/// mandate format do not change.
contract AgentEscrowHSK is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Time the client has to review a delivery before the agent may claim it.
    uint256 public constant REVIEW_PERIOD = 3 days;
    /// @notice Time the arbiter has to resolve a dispute before funds return to the client.
    uint256 public constant DISPUTE_WINDOW = 7 days;

    enum MilestoneStatus {
        Funded, // 0 — funded, work not yet delivered
        Delivered, // 1 — agent submitted a delivery proof, awaiting review
        Released, // 2 — payment released to the agent
        Refunded, // 3 — funds returned to the client
        Disputed // 4 — delivery disputed, awaiting arbiter
    }

    struct Milestone {
        uint256 amount;
        MilestoneStatus status;
        uint256 deliveredAt;
        uint256 disputeRaisedAt;
        bytes32 deliveryHash;
    }

    struct Escrow {
        address client;
        address agent;
        address token; // address(0) = native HSK
        uint256 totalAmount;
        bytes32 taskId;
        bytes32 mandateHash; // bytes32(0) when created without a mandate
        address arbiter;
        uint256 deadline;
        uint256 createdAt;
    }

    /// @notice HSP-style Payment Mandate, signed off-chain by the payer (EIP-712).
    struct Mandate {
        address payer;
        address payee;
        address token;
        uint256 totalAmount;
        bytes32 taskId;
        uint256 nonce;
        uint256 expiry;
        uint256 deadline;
        bytes32 milestonesHash; // keccak256(abi.encode(milestoneAmounts))
    }

    bytes32 public constant MANDATE_TYPEHASH = keccak256(
        "Mandate(address payer,address payee,address token,uint256 totalAmount,bytes32 taskId,uint256 nonce,uint256 expiry,uint256 deadline,bytes32 milestonesHash)"
    );

    uint256 public escrowCount;
    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => Milestone[]) internal _milestones;
    mapping(address => mapping(uint256 => bool)) public usedNonces;

    event EscrowCreated(
        uint256 indexed escrowId,
        bytes32 indexed taskId,
        address indexed client,
        address agent,
        address token,
        uint256 totalAmount,
        bytes32 mandateHash
    );
    event DeliverySubmitted(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        bytes32 deliveryHash,
        address indexed agent
    );
    event MilestoneReleased(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        address indexed agent,
        uint256 amount,
        bytes32 deliveryHash
    );
    event MilestoneRefunded(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        address indexed client,
        uint256 amount,
        string reason
    );
    event MilestoneCancelled(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        uint256 amount
    );
    event DisputeRaised(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        address indexed raisedBy
    );
    event DisputeResolved(
        uint256 indexed escrowId,
        uint256 indexed milestoneIndex,
        bool releasedToAgent,
        address indexed resolvedBy
    );

    error InvalidMandate();
    error ExpiredMandate();
    error NonceAlreadyUsed();
    error MilestonesMismatch();
    error InvalidDeadline();
    error NotClient();
    error NotAgent();
    error NotArbiter();
    error WrongStatus();
    error PastDeadline();
    error ReviewPeriodNotOver();
    error DisputeWindowNotOver();
    error TransferFailed();

    constructor() EIP712("AgentEscrowHSK", "1") {}

    /// @notice EIP-712 digest of a Payment Mandate (exposed for off-chain tooling).
    function mandateDigest(Mandate calldata m) external view returns (bytes32) {
        return _mandateDigest(m);
    }

    function _mandateDigest(Mandate calldata m) internal view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(
                    abi.encode(
                        MANDATE_TYPEHASH,
                        m.payer,
                        m.payee,
                        m.token,
                        m.totalAmount,
                        m.taskId,
                        m.nonce,
                        m.expiry,
                        m.deadline,
                        m.milestonesHash
                    )
                )
            );
    }

    // ------------------------------------------------------------------
    // Creation
    // ------------------------------------------------------------------

    /// @notice Create an escrow from a client-signed Payment Mandate.
    /// @dev For ERC-20 the payer must have approved this contract first, and
    /// anyone (e.g. the agent) may submit the mandate — the client pays no
    /// gas. For native HSK the caller must be the payer and send the funds.
    function createEscrowFromMandate(
        Mandate calldata m,
        bytes calldata signature,
        uint256[] calldata milestoneAmounts,
        address arbiter
    ) external payable nonReentrant returns (uint256 escrowId) {
        if (m.payee == address(0) || m.payer == address(0)) revert InvalidMandate();
        if (m.payer == m.payee) revert InvalidMandate();
        if (block.timestamp > m.expiry) revert ExpiredMandate();
        if (usedNonces[m.payer][m.nonce]) revert NonceAlreadyUsed();
        if (keccak256(abi.encode(milestoneAmounts)) != m.milestonesHash) {
            revert MilestonesMismatch();
        }

        bytes32 digest = _mandateDigest(m);
        if (ECDSA.recover(digest, signature) != m.payer) revert InvalidMandate();

        usedNonces[m.payer][m.nonce] = true;
        return
            _createEscrow(
                m.payer,
                m.payee,
                m.token,
                m.totalAmount,
                m.taskId,
                m.deadline,
                arbiter,
                milestoneAmounts,
                digest
            );
    }

    /// @notice Create an escrow directly (client funds in the same tx).
    function createEscrowDirect(
        address agent,
        address token,
        bytes32 taskId,
        uint256[] calldata milestoneAmounts,
        uint256 deadline,
        address arbiter
    ) external payable nonReentrant returns (uint256 escrowId) {
        uint256 total;
        for (uint256 i = 0; i < milestoneAmounts.length; i++) {
            total += milestoneAmounts[i];
        }
        return
            _createEscrow(
                msg.sender,
                agent,
                token,
                total,
                taskId,
                deadline,
                arbiter,
                milestoneAmounts,
                bytes32(0)
            );
    }

    function _createEscrow(
        address client,
        address agent,
        address token,
        uint256 totalAmount,
        bytes32 taskId,
        uint256 deadline,
        address arbiter,
        uint256[] calldata milestoneAmounts,
        bytes32 mandateHash
    ) internal returns (uint256 escrowId) {
        if (agent == address(0) || client == address(0)) revert InvalidMandate();
        if (client == agent) revert InvalidMandate();
        if (milestoneAmounts.length == 0) revert MilestonesMismatch();
        if (deadline <= block.timestamp) revert InvalidDeadline();
        if (arbiter == address(0)) arbiter = client;

        uint256 total;
        for (uint256 i = 0; i < milestoneAmounts.length; i++) {
            if (milestoneAmounts[i] == 0) revert MilestonesMismatch();
            total += milestoneAmounts[i];
        }
        if (total != totalAmount) revert MilestonesMismatch();

        if (token == address(0)) {
            if (msg.value != totalAmount) revert MilestonesMismatch();
            // Native HSK: the caller fronts the funds, so the caller must be the payer.
            if (msg.sender != client) revert NotClient();
        } else {
            if (msg.value != 0) revert MilestonesMismatch();
            IERC20(token).safeTransferFrom(client, address(this), totalAmount);
        }

        escrowId = escrowCount++;
        escrows[escrowId] = Escrow({
            client: client,
            agent: agent,
            token: token,
            totalAmount: totalAmount,
            taskId: taskId,
            mandateHash: mandateHash,
            arbiter: arbiter,
            deadline: deadline,
            createdAt: block.timestamp
        });
        for (uint256 i = 0; i < milestoneAmounts.length; i++) {
            _milestones[escrowId].push(
                Milestone({
                    amount: milestoneAmounts[i],
                    status: MilestoneStatus.Funded,
                    deliveredAt: 0,
                    disputeRaisedAt: 0,
                    deliveryHash: bytes32(0)
                })
            );
        }

        emit EscrowCreated(
            escrowId,
            taskId,
            client,
            agent,
            token,
            totalAmount,
            mandateHash
        );
    }

    // ------------------------------------------------------------------
    // Milestone lifecycle
    // ------------------------------------------------------------------

    /// @notice Agent submits a delivery proof (keccak256 of the deliverable).
    function submitDelivery(
        uint256 escrowId,
        uint256 milestoneIndex,
        bytes32 deliveryHash
    ) external {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.agent) revert NotAgent();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Funded) revert WrongStatus();
        if (block.timestamp > e.deadline) revert PastDeadline();
        m.status = MilestoneStatus.Delivered;
        m.deliveredAt = block.timestamp;
        m.deliveryHash = deliveryHash;
        emit DeliverySubmitted(escrowId, milestoneIndex, deliveryHash, msg.sender);
    }

    /// @notice Client releases a milestone's payment to the agent.
    function releaseMilestone(uint256 escrowId, uint256 milestoneIndex) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.client) revert NotClient();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (
            m.status != MilestoneStatus.Funded && m.status != MilestoneStatus.Delivered
        ) revert WrongStatus();
        m.status = MilestoneStatus.Released;
        _pay(e.token, e.agent, m.amount);
        emit MilestoneReleased(
            escrowId,
            milestoneIndex,
            e.agent,
            m.amount,
            m.deliveryHash
        );
    }

    /// @notice Agent claims payment after the client ignored a delivery for the review period.
    function claimTimeoutRelease(uint256 escrowId, uint256 milestoneIndex) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.agent) revert NotAgent();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Delivered) revert WrongStatus();
        if (block.timestamp < m.deliveredAt + REVIEW_PERIOD) {
            revert ReviewPeriodNotOver();
        }
        m.status = MilestoneStatus.Released;
        _pay(e.token, e.agent, m.amount);
        emit MilestoneReleased(
            escrowId,
            milestoneIndex,
            e.agent,
            m.amount,
            m.deliveryHash
        );
    }

    /// @notice Client cancels an undelivered milestone and gets its funds back.
    function cancelMilestone(uint256 escrowId, uint256 milestoneIndex) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.client) revert NotClient();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Funded) revert WrongStatus();
        m.status = MilestoneStatus.Refunded;
        _pay(e.token, e.client, m.amount);
        emit MilestoneCancelled(escrowId, milestoneIndex, m.amount);
    }

    /// @notice Client or agent disputes a delivered milestone; funds freeze.
    function raiseDispute(uint256 escrowId, uint256 milestoneIndex) external {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.client && msg.sender != e.agent) revert NotClient();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Delivered) revert WrongStatus();
        m.status = MilestoneStatus.Disputed;
        m.disputeRaisedAt = block.timestamp;
        emit DisputeRaised(escrowId, milestoneIndex, msg.sender);
    }

    /// @notice Arbiter resolves a dispute: pay the agent or refund the client.
    function resolveDispute(
        uint256 escrowId,
        uint256 milestoneIndex,
        bool releaseToAgent
    ) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (msg.sender != e.arbiter) revert NotArbiter();
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Disputed) revert WrongStatus();
        if (releaseToAgent) {
            m.status = MilestoneStatus.Released;
            _pay(e.token, e.agent, m.amount);
            emit MilestoneReleased(
                escrowId,
                milestoneIndex,
                e.agent,
                m.amount,
                m.deliveryHash
            );
        } else {
            m.status = MilestoneStatus.Refunded;
            _pay(e.token, e.client, m.amount);
            emit MilestoneRefunded(
                escrowId,
                milestoneIndex,
                e.client,
                m.amount,
                "dispute resolved for client"
            );
        }
        emit DisputeResolved(escrowId, milestoneIndex, releaseToAgent, msg.sender);
    }

    /// @notice Anyone may close an unresolved dispute after the window: funds return to the client.
    function resolveDisputeTimeout(uint256 escrowId, uint256 milestoneIndex) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        Milestone storage m = _milestones[escrowId][milestoneIndex];
        if (m.status != MilestoneStatus.Disputed) revert WrongStatus();
        if (block.timestamp < m.disputeRaisedAt + DISPUTE_WINDOW) {
            revert DisputeWindowNotOver();
        }
        m.status = MilestoneStatus.Refunded;
        _pay(e.token, e.client, m.amount);
        emit MilestoneRefunded(
            escrowId,
            milestoneIndex,
            e.client,
            m.amount,
            "dispute timed out"
        );
        emit DisputeResolved(escrowId, milestoneIndex, false, msg.sender);
    }

    // ------------------------------------------------------------------
    // Views & payments
    // ------------------------------------------------------------------

    function milestonesOf(uint256 escrowId) external view returns (Milestone[] memory) {
        return _milestones[escrowId];
    }

    function milestoneCount(uint256 escrowId) external view returns (uint256) {
        return _milestones[escrowId].length;
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok, ) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
