// Demo worker agent.
//
// A real worker agent would do the actual task (research, code, design...).
// For the hackathon demo the worker produces a structured, deterministic work
// product from the task brief — a short report — and hashes it. The hash is
// what goes on-chain as the delivery proof; the full artifact is served by
// the API so the client (and the judges) can verify hash == artifact.
//
// The worker is deliberately honest: it is labelled a demo worker, and the
// escrow contract does not care what the work is — only that the client
// verifies the delivery before releasing payment.
const { ethers } = require("ethers");

function produceDelivery(task, milestoneIndex) {
  const milestone = task.milestones[milestoneIndex];
  const lines = [
    `# Delivery — ${task.title} (milestone ${milestoneIndex + 1})`,
    ``,
    `Task: ${task.id}`,
    `Brief: ${task.brief}`,
    `Milestone: ${milestone.label} — ${milestone.amount} ${task.tokenSymbol}`,
    `Agent: ${task.agent}`,
    `Client: ${task.client}`,
    ``,
    `## Work product`,
    ``,
    `1. Scope confirmed against the brief: "${task.brief}"`,
    `2. Deliverable prepared for milestone "${milestone.label}".`,
    `3. Quality checks: brief coverage OK, format OK, hash recorded on-chain.`,
    ``,
    `## Notes`,
    ``,
    `Produced by the AgentEscrowHSK demo worker. In production the worker is`,
    `the agent the client actually hired; the escrow only verifies that a`,
    `delivery was submitted and lets the client judge it before paying.`,
  ];
  const content = lines.join("\n");
  const contentHash = ethers.keccak256(ethers.toUtf8Bytes(content));
  return {
    taskId: task.id,
    milestoneIndex,
    label: milestone.label,
    content,
    contentHash,
    producedAt: new Date().toISOString(),
  };
}

module.exports = { produceDelivery };
