# AgentEscrowHSK — Milestone escrow for agent work on HSK Chain

**HSK Chain Horizon Hackathon Seoul — Track B: Agent Payments & A2A Settlement**
($6,000 per track · submission deadline Thu 3 Dec 2026 11:00 WIB)

A client hires an AI agent for a task split into milestones. The client funds an
escrow up front; the agent submits a delivery proof (hash) per milestone; the
client releases that milestone's payment after verifying the delivery. If the
client goes silent, the agent can claim a timeout release. Disputes go to a
designated arbiter. Every transition emits an event — the on-chain receipt trail.

## The problem

AI agents can already be paid (x402, HSP mandates). What they cannot do is get
paid **for work done, fairly**: today the client either pays up front and hopes,
or the agent works first and hopes. There is no trust-minimized middle ground —
no escrow, no per-milestone verification, no dispute path. On a chain with almost
no DeFi liquidity, the answer is not another trading bot; it is payment
infrastructure for the work agents actually do.

## The solution

- **HSP-style Payment Mandate (EIP-712).** The client signs a mandate off-chain
  (`payer, payee, token, totalAmount, taskId, nonce, expiry, deadline,
  milestonesHash`). The agent — or any relayer — submits it on-chain, so the
  client pays no gas for ERC-20 escrows.
- **Milestone escrow contract (`AgentEscrowHSK`).** Holds native HSK or any
  ERC-20. Milestone lifecycle: `Funded → Delivered → Released | Refunded |
  Disputed → Resolved`. Review period 3 days (agent timeout-claims if the client
  is silent), dispute window 7 days (unresolved disputes refund the client).
- **x402-style paid deliverable.** `GET /api/tasks/:id/deliverable` answers
  **HTTP 402** with machine-readable payment terms until the milestone is
  escrowed; with a valid `X-Payment` mandate proof it returns the artifact.
- **Demo worker agent.** Produces a structured work product per milestone and
  hashes it; the hash is the on-chain delivery proof. (Labelled a demo worker —
  in production the worker is the agent the client actually hired.)
- **Demo frontend.** One page: connect wallet → create task → sign mandate &
  fund escrow → worker delivers → client releases / disputes. Explorer links
  everywhere.

## How this differs from AgentSettle

[AgentSettle](https://github.com/0xultravioleta) (Ultravioleta DAO, same track) is a
**plain agent-to-agent payment**: HTTP 402 → gasless USDC transfer → one on-chain
receipt (real 0.10 USDC payment, HSP tested, receipt contract on HSK mainnet).
AgentEscrowHSK is a **different product on the same rails**: the money is escrowed
*for work*, released *per milestone after verified delivery*, with a *dispute path*
and timeout protections for both sides. Same HSP mandate shape — different job:
paying for *work done*, not just moving money.

## Architecture

```
Client (wallet) ──signs EIP-712 Payment Mandate──▶ Agent / relayer
                                                        │ submits mandate
                                                        ▼
Demo server (Node.js) ── HSP Gateway adapter ──▶ AgentEscrowHSK (HSK Chain)
  • /api/tasks (create, mandate)                 • createEscrowFromMandate
  • /api/tasks/:id/deliver (worker)              • submitDelivery (hash)
  • /api/tasks/:id/deliverable (x402: 402)       • releaseMilestone / claimTimeoutRelease
  • /api/hsp/* (verify / settle — stub)          • raiseDispute / resolveDispute
  • demo worker (produceDelivery)               • events = on-chain receipts
```

## HSP status — read this before judging

HSP (HashKey Settlement Platform) is real: x402-compatible, Mandate-based,
Master Account + Settlement Protocol modules, live integrations with ONERWAY and
Pandabot Cafe. **But there is no publicly reachable HSP API endpoint or developer
portal as of 29 Nov 2026.** Checked directly during the build:

- The DoraHacks page lists "HSP API documentation" as plain text with **no URL**;
  the manual is said to be "in the top menu at HashFans" (`hashfans.io`) — no
  developer docs found there.
- The HSP merchant backend (`merchant.hashkey.com`) is a login-gated merchant
  dashboard, not a developer API.
- Google returns only the HashKey Global *exchange* trading API
  (`docs.hashkey.com`, `hashkeyglobal-apidoc.readme.io`) — a different product.
- AINave's mirror says "HSP API documentation is provided for participants" —
  no URL is published anywhere public.

So this entry **does not fake an HSP integration**. The mandate is verified
locally (EIP-712) and settled on-chain via `AgentEscrowHSK` — the same mandate,
the same verify-then-execute semantics. The Gateway call is a documented stub in
`server/hsp-gateway.js`. When HSP publishes an endpoint or grants access, set
`HSP_GATEWAY_URL` and implement `remoteVerify`/`remoteExecute` against it; the
mandate format and the escrow contract do not change.

## Token choice (verified on-chain)

- **Testnet demo: native HSK.** The HSK testnet faucet (`https://faucet.hsk.xyz`)
  gives 0.1 HSK per address per 24h (the button says "1 HSK", but the on-chain
  drip verified 29 Nov 2026 is 0.1 HSK); there is no bridged stablecoin on testnet.
- **Mainnet: same contract, any ERC-20.** Verified on the HSK mainnet explorer
  (`https://hsk.blockscout.com`):
  - Bridged USDC (`USDC.e`): `0x054ed45810DbBAb8B27668922D110669c9D88D0a`
    (verified contract, ~1,799 USDC.e supply)
  - Tether USD (`USDT`): `0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029`
    (verified contract, ~1.17M USDT supply — matches L2Beat)
- The escrow accepts `token == address(0)` (native HSK) or any ERC-20, so the
  mainnet deploy needs no code change — only the token address.

## Chain facts (verified)

| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 177 | 133 |
| RPC | https://mainnet.hsk.xyz | https://testnet.hsk.xyz |
| Explorer | https://hsk.blockscout.com (also explorer.hsk.xyz) | https://testnet-explorer.hskchain.net |
| Faucet | — | https://faucet.hsk.xyz (0.1 HSK / address / 24h) |

## Deployed addresses

Deployed to HSK testnet (chain 133) on 29 Nov 2026 — verified on-chain with a full end-to-end lifecycle (escrow #0: create 0.03 HSK → deliver → release 0.01 HSK to the agent; milestone 1 `Released`, milestone 2 `Funded`).

Faucet note: the faucet button says "1 HSK" but the on-chain drip is **0.1 HSK** per address per 24h (faucet tx `0xeecd7c3f187f540ad9ff025ba6de8dbe016a5ea3cb25aab738760d9a190556fa`, verified via RPC 29 Nov 2026). One claim funds everything at current gas (~1 gwei): deployer sends 0.02 HSK to the agent and 0.06 HSK to the client (scripted in `scripts/fund-team.js`).

| Role | Testnet address (chain 133) | Funded |
|---|---|---|
| Deployer | `0x265B00A2b5eD5B6F9d22aB61B6Fd8f036ae77Ab2` | 0.1 HSK from https://faucet.hsk.xyz |
| Agent (worker) | `0x54A99Ad6DB9b232dAB2C5100290a3E1abe46E726` | 0.02 HSK (from deployer) |
| Client | `0xa1235899af3C5FDAABAc0a1A79CC76FB871B46D5` | 0.06 HSK (from deployer) |

To reproduce: `node scripts/fund-team.js`, then `npx hardhat run scripts/deploy.js --network hskTestnet` (writes `deployments/testnet.json`), then `node scripts/e2e.js`. Mainnet deploy happens in Step 4 with the user's wallet — never from an agent key.

| Contract | Testnet (133) | Mainnet (177) |
|---|---|---|
| AgentEscrowHSK | [`0xF49b72af5176Af2B48B55066a2031da2DD5ebFcC`](https://testnet-explorer.hskchain.net/address/0xF49b72af5176Af2B48B55066a2031da2DD5ebFcC) | _Step 4_ |
| MockERC20 (dUSD, demo only) | [`0x2D0879Fe8eDc08Ebc8aDAe57BC2F3Ef4bdFAb9d0`](https://testnet-explorer.hskchain.net/address/0x2D0879Fe8eDc08Ebc8aDAe57BC2F3Ef4bdFAb9d0) | — |

## Sepolia USDC payment test (2 Dec 2026)

Following the organizer's guidance to test payments with Circle USDC on Ethereum Sepolia, the full milestone flow was run end to end with real ERC-20 payments (full record: [`deployments/sepolia.json`](deployments/sepolia.json)):

- Escrow (Sepolia): [`0xF49b72af5176Af2B48B55066a2031da2DD5ebFcC`](https://sepolia.etherscan.io/address/0xF49b72af5176Af2B48B55066a2031da2DD5ebFcC) (same address as the HSK testnet deployment by CREATE coincidence — same deployer + nonce)
- Task: "Write a 1-page market brief on HSK Chain DeFi" — 3 USDC escrowed in two milestones (Draft brief 1 USDC, Final brief 2 USDC), both delivered and released
- Result: agent received exactly **3.00 USDC** (verified on-chain; client 20 → 17 USDC)
- Key transactions: [create escrow](https://sepolia.etherscan.io/tx/0x7fb0e76539d050999ec7772e4b4ba3b838e93fe518b25b0207a2825b93a2ce95) · [release milestone 1](https://sepolia.etherscan.io/tx/0xea138b255665c71f9447756dd21b59837ee68d3ef7aff975e64f593027911996) · [release milestone 2](https://sepolia.etherscan.io/tx/0x35af22bda56d22d1ddaa5c5cc218cb24c07500fd4a4a1edfd1d2b3635e6584fe)

Reproduce: `npx hardhat run scripts/sepolia-payment-test.js --network sepolia` (needs Sepolia ETH for gas + Circle USDC from https://faucet.circle.com/).

## Run locally

```bash
npm install
npx hardhat compile
npx hardhat test          # 19 tests: mandate, lifecycle, disputes, timeouts
cp .env.example .env      # fill in ESCROW_ADDRESS + keys (see below)
node server/index.js      # http://localhost:3000
```

## Deploy to HSK testnet

```bash
# 1. Fund the deployer + agent addresses from the faucet (browser):
#    https://faucet.hsk.xyz — 0.1 HSK per address per 24h.
# 2. Put the throwaway testnet keys in .env (DEPLOYER_PRIVATE_KEY, AGENT_PRIVATE_KEY, CLIENT_PRIVATE_KEY).
npx hardhat run scripts/deploy.js --network hskTestnet
#    -> writes deployments/testnet.json (escrow + mock dUSD addresses)
# 3. Fill ESCROW_ADDRESS + AGENT_PRIVATE_KEY in .env, then:
node server/index.js
# 4. End-to-end check (fund -> deliver -> release) on testnet:
CLIENT_PRIVATE_KEY=0x... AGENT_PRIVATE_KEY=0x... node scripts/e2e.js
```

## Demo flow (for the video)

1. Open the frontend, connect MetaMask (HSK testnet, chain 133).
2. Create a task: 2 milestones (e.g. Draft 0.01 HSK, Final 0.02 HSK).
3. Click **Sign mandate & fund escrow** — sign the EIP-712 mandate, confirm the
   funding transaction. Show the `EscrowCreated` event / explorer link.
4. Click **Run worker (deliver)** on milestone 1 — the worker submits the
   delivery hash on-chain.
5. Click **Release** — 0.01 HSK moves to the agent. Show the agent balance.
6. (Optional) Show the 402: fetch `/api/tasks/<id>/deliverable` without payment,
   then with the mandate proof.

## Tests

`npx hardhat test` — **19 passing** (run 29 Nov 2026): direct + mandate escrow
creation (native + ERC-20), wrong-signer / expired / reused-nonce / hash-mismatch
rejections, happy path, timeout release (3-day review), cancel-before-delivery
refund, dispute resolve-for-agent / resolve-for-client / arbiter-only /
dispute-timeout refund, ERC-20 happy path, delivery-after-deadline rejection.

## Project layout

```
contracts/AgentEscrowHSK.sol  — milestone escrow + EIP-712 Payment Mandate
contracts/MockERC20.sol       — demo stablecoin (tests + testnet demo only)
test/AgentEscrowHSK.test.js    — 19 Hardhat tests
server/                       — Node.js API + x402 402 flow + HSP Gateway stub + demo worker
public/index.html             — demo frontend (MetaMask + ethers.js)
scripts/deploy.js             — deploy to HSK testnet/mainnet
scripts/e2e.js                — full lifecycle check on testnet
deployments/                  — deployed addresses (filled after deploy)
```

## What remains

- [x] Fund deployer + agent testnet addresses via the faucet (browser step) — done 29 Nov 2026, 0.1 HSK claimed.
- [x] Deploy to HSK testnet, run `scripts/e2e.js`, record addresses here — done 29 Nov 2026 (escrow `0xF49b72af5176Af2B48B55066a2031da2DD5ebFcC`, E2E OK).
- [ ] Demo video (user records, YouTube Unlisted).
- [ ] Mainnet deploy with the user's wallet (Step 4) — required to claim a prize.
- [ ] Submit on DoraHacks before Thu 3 Dec 2026 11:00 WIB (Git link + video).

## License

MIT — see `LICENSE`.
