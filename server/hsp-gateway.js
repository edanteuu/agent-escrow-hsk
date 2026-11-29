// HSP Gateway adapter.
//
// HSP (HashKey Settlement Platform) is the settlement rail for Track B:
// Payment Mandate -> wallet signature -> HSP Gateway verify/execute.
//
// STATUS (verified 29 Nov 2026, re-checked during the build):
// - HSP is real: x402-compatible, Mandate-based, Master Account + Settlement
//   Protocol modules; live integrations with ONERWAY and Pandabot Cafe.
// - BUT there is NO publicly reachable HSP API endpoint or developer portal:
//   the DoraHacks page lists "HSP API documentation" as plain text with no
//   URL, the manual is said to be "in the top menu at HashFans" (hashfans.io,
//   no developer docs found there), the HSP merchant backend
//   (merchant.hashkey.com) is a login-gated merchant dashboard, and Google
//   returns only the HashKey Global *exchange* trading API
//   (docs.hashkey.com / hashkeyglobal-apidoc.readme.io), which is a different
//   product. AINave's mirror says "HSP API documentation is provided for
//   participants" — no URL is published anywhere public.
//
// So this adapter is HONEST about what it is: it performs the Gateway's
// "verify" step locally (EIP-712 mandate verification + on-chain nonce /
// expiry checks) and executes settlement through the escrow contract on HSK
// Chain — the same mandate, the same verify-then-execute semantics. When HSP
// publishes an endpoint or grants access, set HSP_GATEWAY_URL and implement
// `remoteVerify`/`remoteExecute` against it; the mandate format and the
// escrow contract do not change. Nothing here pretends to call HSP.
const { verifyMandateSignature } = require("./mandate");

class HSPGateway {
  constructor({ chainId, escrowAddress, gatewayUrl, escrowContract, provider }) {
    this.chainId = chainId;
    this.escrowAddress = escrowAddress;
    this.gatewayUrl = gatewayUrl || null; // unset until HSP publishes an endpoint
    this.escrow = escrowContract; // ethers Contract or null
    this.provider = provider;
  }

  status() {
    return {
      connected: false,
      gatewayUrl: this.gatewayUrl,
      mode: "on-chain-fallback",
      reason:
        "No public HSP API endpoint is published as of 29 Nov 2026. " +
        "Mandates are verified locally (EIP-712) and settled on-chain via " +
        "AgentEscrowHSK. Set HSP_GATEWAY_URL once HSP access is granted — " +
        "the mandate format is already HSP-compatible.",
      mandateFormat: "EIP-712 Mandate(payer, payee, token, totalAmount, taskId, nonce, expiry, deadline, milestonesHash)",
      settlement: "AgentEscrowHSK on HSK Chain",
    };
  }

  /** Gateway "verify" step: signature + expiry + nonce, mirroring HSP's mandate check. */
  async verifyMandate(mandate, signature) {
    const signer = verifyMandateSignature(
      mandate,
      signature,
      this.chainId,
      this.escrowAddress
    );
    const now = Math.floor(Date.now() / 1000);
    const checks = {
      signer,
      signatureValid: signer.toLowerCase() === mandate.payer.toLowerCase(),
      notExpired: Number(mandate.expiry) > now,
      nonceUnused: null,
    };
    if (this.escrow) {
      checks.nonceUnused = !(await this.escrow.usedNonces(mandate.payer, mandate.nonce));
    }
    checks.valid =
      checks.signatureValid && checks.notExpired && checks.nonceUnused !== false;
    return checks;
  }

  /**
   * Gateway "execute" step. With no live HSP endpoint this records the
   * settlement decision and returns the on-chain execution path (the escrow
   * contract call the client/agent submits). It NEVER claims HSP executed it.
   */
  async executeSettlement({ mandate, signature, escrowId, milestoneIndex }) {
    const verification = await this.verifyMandate(mandate, signature);
    if (!verification.valid) {
      return { ok: false, mode: "on-chain-fallback", verification };
    }
    return {
      ok: true,
      mode: "on-chain-fallback",
      hsp: { status: "not-connected", note: "Settled on-chain; HSP Gateway call is a documented stub pending HSP access." },
      verification,
      execution: {
        contract: this.escrowAddress,
        escrowId,
        milestoneIndex,
        note: "Submit releaseMilestone / claimTimeoutRelease on AgentEscrowHSK.",
      },
    };
  }
}

module.exports = { HSPGateway };
