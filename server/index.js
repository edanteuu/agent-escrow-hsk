// AgentEscrowHSK demo server.
//
// - Serves the demo frontend (public/).
// - Task API: create tasks, build HSP-style Payment Mandates, verify them
//   through the HSP Gateway adapter (on-chain fallback — see hsp-gateway.js).
// - x402-style paid-delivery endpoint: GET /api/tasks/:id/deliverable returns
//   HTTP 402 with payment terms until the milestone is escrowed; with a valid
//   X-Payment proof it returns the delivery artifact.
// - The demo worker (server wallet) submits delivery proofs on-chain.
//
// Run:  npm install && npx hardhat compile && cp .env.example .env (fill in)
//       node server/index.js   -> http://localhost:3000
require("dotenv").config();
const express = require("express");
const path = require("path");
const { ethers } = require("ethers");
const { ESCROW_ABI } = require("./abi");
const { buildMandate, verifyMandateSignature } = require("./mandate");
const { HSPGateway } = require("./hsp-gateway");
const { produceDelivery } = require("./worker");
const store = require("./store");

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = process.env.RPC_URL || "https://testnet.hsk.xyz";
const CHAIN_ID = Number(process.env.CHAIN_ID || 133);
const ESCROW_ADDRESS = process.env.ESCROW_ADDRESS || "";
const EXPLORER =
  process.env.EXPLORER_URL || "https://testnet-explorer.hskchain.net";
const NATIVE = ethers.ZeroAddress;
const TOKEN_SYMBOL = process.env.TOKEN_SYMBOL || "HSK";

const provider = new ethers.JsonRpcProvider(RPC_URL);
let escrow = null;
if (ESCROW_ADDRESS) {
  escrow = new ethers.Contract(ESCROW_ADDRESS, ESCROW_ABI, provider);
}
let agentWallet = null;
if (process.env.AGENT_PRIVATE_KEY) {
  agentWallet = new ethers.Wallet(process.env.AGENT_PRIVATE_KEY, provider);
}

const gateway = new HSPGateway({
  chainId: CHAIN_ID,
  escrowAddress: ESCROW_ADDRESS,
  gatewayUrl: process.env.HSP_GATEWAY_URL || null,
  escrowContract: escrow,
  provider,
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

function taskIdFor(title) {
  return ethers.keccak256(
    ethers.toUtf8Bytes(`${title}-${Date.now()}-${Math.random()}`)
  );
}

app.get("/api/config", (req, res) => {
  res.json({
    chainId: CHAIN_ID,
    rpcUrl: RPC_URL,
    escrowAddress: ESCROW_ADDRESS,
    explorer: EXPLORER,
    networkName: CHAIN_ID === 177 ? "HSK Chain Mainnet" : "HSK Chain Testnet",
    agentAddress: agentWallet ? agentWallet.address : null,
    hsp: gateway.status(),
  });
});

app.get("/api/hsp/status", (req, res) => res.json(gateway.status()));

// ---- Tasks ---------------------------------------------------------------
app.post("/api/tasks", (req, res) => {
  const {
    title,
    brief,
    client,
    agent,
    token,
    tokenSymbol,
    milestoneLabels,
    milestoneAmounts,
    deadlineDays,
    arbiter,
  } = req.body;
  if (!title || !brief || !client || !agent || !milestoneAmounts?.length) {
    return res.status(400).json({ error: "title, brief, client, agent and milestoneAmounts are required" });
  }
  const amounts = milestoneAmounts.map((a) => BigInt(a));
  const total = amounts.reduce((a, b) => a + b, 0n);
  const now = Math.floor(Date.now() / 1000);
  const task = {
    id: taskIdFor(title),
    title,
    brief,
    client,
    agent,
    token: token || NATIVE,
    tokenSymbol: tokenSymbol || TOKEN_SYMBOL,
    milestones: amounts.map((amount, i) => ({
      label: (milestoneLabels && milestoneLabels[i]) || `Milestone ${i + 1}`,
      amount: amount.toString(),
      status: "created",
    })),
    totalAmount: total.toString(),
    deadline: now + Number(deadlineDays || 7) * 86400,
    arbiter: arbiter || client,
    nonce: Date.now(),
    escrowId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  // The mandate the client signs (EIP-712) to fund the escrow.
  task.mandate = buildMandate({
    payer: client,
    payee: agent,
    token: task.token,
    totalAmount: total,
    taskId: task.id,
    nonce: task.nonce,
    expiry: now + 3600,
    deadline: task.deadline,
    milestoneAmounts: amounts,
  });
  store.createTask(task);
  res.json({ task, mandate: task.mandate });
});

app.get("/api/tasks", (req, res) => res.json({ tasks: store.listTasks() }));

app.get("/api/tasks/:id", async (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return res.status(404).json({ error: "task not found" });
  let onchain = null;
  if (escrow && task.escrowId !== null && task.escrowId !== undefined) {
    try {
      const e = await escrow.escrows(task.escrowId);
      const ms = await escrow.milestonesOf(task.escrowId);
      onchain = {
        client: e.client,
        agent: e.agent,
        token: e.token,
        totalAmount: e.totalAmount.toString(),
        deadline: Number(e.deadline),
        milestones: ms.map((m) => ({
          amount: m.amount.toString(),
          status: Number(m.status), // 0 Funded, 1 Delivered, 2 Released, 3 Refunded, 4 Disputed
          deliveredAt: Number(m.deliveredAt),
          deliveryHash: m.deliveryHash,
        })),
      };
    } catch (err) {
      onchain = { error: String(err && err.message ? err.message : err) };
    }
  }
  res.json({ task, onchain });
});

app.post("/api/tasks/:id/escrow", (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return res.status(404).json({ error: "task not found" });
  const { escrowId, txHash } = req.body;
  if (escrowId === undefined) return res.status(400).json({ error: "escrowId required" });
  store.updateTask(task.id, { escrowId: Number(escrowId), txHash: txHash || null });
  res.json({ ok: true });
});

// ---- Delivery (worker submits the proof on-chain) ------------------------
app.post("/api/tasks/:id/deliver", async (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return res.status(404).json({ error: "task not found" });
  if (!escrow || !agentWallet) {
    return res.status(500).json({ error: "server not configured: ESCROW_ADDRESS / AGENT_PRIVATE_KEY missing" });
  }
  const milestoneIndex = Number(req.body.milestoneIndex || 0);
  if (task.escrowId === null || task.escrowId === undefined) {
    return res.status(400).json({ error: "escrow not funded yet" });
  }
  const delivery = produceDelivery(task, milestoneIndex);
  try {
    const escrowWithSigner = escrow.connect(agentWallet);
    const tx = await escrowWithSigner.submitDelivery(task.escrowId, milestoneIndex, delivery.contentHash);
    const receipt = await tx.wait();
    store.updateTask(task.id, {
      milestones: task.milestones.map((m, i) =>
        i === milestoneIndex ? { ...m, status: "delivered", deliveryHash: delivery.contentHash } : m
      ),
    });
    res.json({ ok: true, delivery, txHash: receipt.hash });
  } catch (err) {
    res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
});

// ---- x402-style paid deliverable ------------------------------------------
// GET /api/tasks/:id/deliverable?milestone=0
//  - Milestone not escrowed yet  -> HTTP 402 + payment terms (x402 style).
//  - X-Payment header present    -> verify mandate + escrow, return artifact.
//  - Milestone delivered         -> return the artifact.
app.get("/api/tasks/:id/deliverable", async (req, res) => {
  const task = store.getTask(req.params.id);
  if (!task) return res.status(404).json({ error: "task not found" });
  const milestoneIndex = Number(req.query.milestone || 0);
  const milestone = task.milestones[milestoneIndex];
  if (!milestone) return res.status(404).json({ error: "milestone not found" });

  let funded = false;
  if (escrow && task.escrowId !== null && task.escrowId !== undefined) {
    try {
      const ms = await escrow.milestonesOf(task.escrowId);
      funded = Number(ms[milestoneIndex].status) >= 1; // Delivered or beyond
    } catch { /* ignore, treat as unfunded */ }
  }

  const accepts = {
    scheme: "exact",
    network: CHAIN_ID === 177 ? "hsk-mainnet" : "hsk-testnet",
    amount: milestone.amount,
    asset: task.token,
    assetSymbol: task.tokenSymbol,
    payee: task.agent,
    escrowContract: ESCROW_ADDRESS,
    taskId: task.id,
    milestoneIndex,
    description: `Milestone "${milestone.label}" of task "${task.title}"`,
  };

  const payment = req.headers["x-payment"];
  if (!funded && !payment) {
    // x402: 402 Payment Required with machine-readable terms.
    return res.status(402).json({
      error: "Payment Required",
      x402: { version: 1, accepts: [accepts] },
      hint: "Fund the milestone escrow (sign the Payment Mandate), then retry with an X-Payment header: base64 JSON {mandate, signature, escrowId}.",
    });
  }
  if (payment && !funded) {
    try {
      const proof = JSON.parse(Buffer.from(payment, "base64").toString("utf8"));
      const signer = verifyMandateSignature(proof.mandate, proof.signature, CHAIN_ID, ESCROW_ADDRESS);
      if (signer.toLowerCase() !== task.client.toLowerCase()) {
        return res.status(402).json({ error: "Payment Required", reason: "mandate signer is not the task client" });
      }
      // Proof accepted: the mandate is valid; the escrow tx is the client's
      // next step. Return the artifact preview (full artifact after funding).
      return res.json({
        ok: true,
        paymentVerified: true,
        signer,
        note: "Mandate signature verified. Fund the escrow on-chain, then the full deliverable unlocks.",
        accepts: [accepts],
      });
    } catch (err) {
      return res.status(402).json({ error: "Payment Required", reason: String(err && err.message ? err.message : err) });
    }
  }

  const delivery = produceDelivery(task, milestoneIndex);
  res.json({ ok: true, funded, delivery });
});

// ---- HSP gateway verify/execute (honest stub — see hsp-gateway.js) --------
app.post("/api/hsp/verify", async (req, res) => {
  const { mandate, signature } = req.body;
  if (!mandate || !signature) return res.status(400).json({ error: "mandate and signature required" });
  try {
    res.json(await gateway.verifyMandate(mandate, signature));
  } catch (err) {
    res.status(400).json({ error: String(err && err.message ? err.message : err) });
  }
});

app.post("/api/hsp/settle", async (req, res) => {
  try {
    res.json(await gateway.executeSettlement(req.body));
  } catch (err) {
    res.status(400).json({ error: String(err && err.message ? err.message : err) });
  }
});

app.listen(PORT, () => {
  console.log(`AgentEscrowHSK server on http://localhost:${PORT}`);
  console.log(`chain ${CHAIN_ID} rpc ${RPC_URL}`);
  console.log(`escrow ${ESCROW_ADDRESS || "(not set — set ESCROW_ADDRESS after deploy)"}`);
  console.log(`agent wallet ${agentWallet ? agentWallet.address : "(not set — set AGENT_PRIVATE_KEY)"}`);
  console.log(`HSP gateway: ${gateway.status().mode} (${gateway.status().reason.slice(0, 80)}...)`);
});
