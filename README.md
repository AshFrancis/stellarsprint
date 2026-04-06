# Santa's Stellar Sprint

An infinite runner game with server-verified scores and an on-chain leaderboard on Stellar Soroban. Players control Santa running across snowy rooftops. The backend can replay any run to verify its score — no client-side cheating possible.

![Santa's Stellar Sprint](packages/frontend/public/opengraph.png)

## How It Works

```
┌─────────────┐      ┌─────────────┐      ┌─────────────┐
│   Frontend  │ ←──→ │   Backend   │ ←──→ │  Soroban    │
│  (Phaser 3) │      │  (Verifier) │      │  Contract   │
└─────────────┘      └─────────────┘      └─────────────┘
        ↓                   ↓
   ┌─────────────────────────────┐
   │   @santa-runner/simulation  │
   │   (shared deterministic     │
   │    game logic)              │
   └─────────────────────────────┘
```

### Run Flow

1. Player connects their Freighter wallet (or plays as guest)
2. On game start, the backend generates a `run_id` + random `seed`
3. The client runs the game and records all inputs per tick
4. On death, the client submits `{ run_id, inputs, claimed_score }`
5. The backend replays the run with the same seed and inputs
6. If `replayed_score === claimed_score`, the score is recorded
7. If it's a personal best, it's submitted to the Soroban smart contract

### Anti-Cheat

| Threat | Mitigation |
|---|---|
| Modified score | Backend replays the run and derives the score itself |
| Fake inputs | Replay catches physics violations immediately |
| RNG manipulation | Seed is generated server-side; client never sees it before play |
| Speedhacking | Timing bounds reject runs that complete too fast or slow |

### Why Determinism Matters

The simulation package uses:
- **Fixed-point math** (16.16 format) — no floating-point drift between machines
- **Seeded PRNG** (xorshift128+) — same seed produces the same level every time
- **Fixed tick rate** (120 ticks/second) — results are frame-rate independent

Both the frontend and backend import the exact same `@santa-runner/simulation` package. The backend can replay any run and get the byte-identical score.

---

## Packages

| Package | Description |
|---|---|
| `packages/simulation` | Deterministic game logic — the single source of truth for physics and scoring |
| `packages/frontend` | Phaser 3 game client with Stellar wallet integration |
| `packages/backend` | Express server: issues seeds, verifies runs, manages leaderboard |
| `contracts/santa-runner` | Soroban smart contract: stores personal bests, pays out prize pool |

---

## Prerequisites

- **Node.js** ≥ 18
- **pnpm** ≥ 9 (`npm install -g pnpm`)
- **Rust** + **wasm32 target** (for contract builds only)
- **Stellar CLI** (for contract deployment only)
- **Freighter wallet** browser extension (to play with a real address)

---

## Quick Start (Local Dev)

```bash
# 1. Install dependencies
pnpm install

# 2. Build the shared simulation package first
pnpm --filter simulation build

# 3. Copy and configure backend environment
cp packages/backend/.env.example packages/backend/.env
# Edit .env — the defaults work for local dev without chain submission

# 4. Start backend (terminal 1)
pnpm dev:backend

# 5. Start frontend (terminal 2)
pnpm dev:frontend
```

Open http://localhost:3000 to play.

> The frontend dev server proxies `/api` requests to `localhost:3001`, so you don't need any CORS config.

---

## Environment Variables

Copy `packages/backend/.env.example` to `packages/backend/.env` and set:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Backend HTTP port |
| `PRIZE_POOL` | `1000 XLM` | Displayed prize pool (informational) |
| `COMPETITION_END` | `2026-01-01T00:00:00Z` | When the competition ends |
| `ENABLE_CHAIN_SUBMISSION` | `false` | Set `true` to submit scores on-chain (disabled automatically on localhost) |
| `SOROBAN_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint |
| `STELLAR_NETWORK` | `Test SDF Network ; September 2015` | Network passphrase |
| `CONTRACT_ID` | _(empty)_ | Deployed contract address |
| `ADMIN_SECRET` | _(empty)_ | Secret key of the contract admin account |
| `DB_PATH` | `./data/santa-runner.db` | SQLite database path |

> **Never commit `ADMIN_SECRET`.** It controls the contract and holds prize funds.

---

## Running Tests

```bash
# Unit + determinism tests for the simulation package
pnpm test

# Stress test: 10,000+ tick determinism check
pnpm test:determinism
```

---

## Building for Production

```bash
pnpm build
```

This builds all three packages in dependency order. The backend serves the compiled frontend as static files from `packages/frontend/dist/`.

---

## Contract Deployment (Testnet)

You'll need the [Stellar CLI](https://developers.stellar.org/docs/tools/stellar-cli) and a funded testnet account.

```bash
# Generate an admin keypair (save the secret!)
stellar keys generate admin --network testnet
stellar keys fund admin --network testnet

# Build the contract
cd contracts/santa-runner
stellar contract build

# Deploy to testnet
stellar contract deploy \
  --wasm target/wasm32-unknown-unknown/release/santa_runner_contract.wasm \
  --source admin \
  --network testnet

# Initialize the contract (replace placeholders)
stellar contract invoke \
  --id <CONTRACT_ID> \
  --source admin \
  --network testnet \
  -- init \
  --admin <ADMIN_PUBLIC_KEY> \
  --end_time <UNIX_TIMESTAMP> \
  --token <XLM_TOKEN_CONTRACT_ID> \
  --epoch_duration 604800
```

Then set `CONTRACT_ID` and `ADMIN_SECRET` in your `.env`.

---

## Deployment (Fly.io)

The project includes a `Dockerfile` and `fly.toml` for Fly.io.

```bash
# First deploy
fly launch

# Set secrets (never use fly.toml for sensitive values)
fly secrets set ADMIN_SECRET=<your_secret>
fly secrets set CONTRACT_ID=<your_contract_id>
fly secrets set ENABLE_CHAIN_SUBMISSION=true

# Deploy updates
fly deploy
```

The SQLite database is stored on a persistent Fly volume (`santa_data` → `/data`).

---

## API Reference

### Run Lifecycle

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/run/start` | Start a run — returns `{ run_id, seed }` |
| `POST` | `/api/run/submit` | Submit inputs + claimed score for verification |
| `POST` | `/api/run/keepalive` | Keep an active run from timing out |

### Leaderboard & Stats

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/leaderboard` | Top 10 players this epoch |
| `GET` | `/api/rounds` | All competition rounds |
| `GET` | `/api/rounds/:id/board` | Leaderboard for a specific round |
| `GET` | `/api/stats/global` | Global game statistics |
| `GET` | `/api/stats/player/:pubkey` | Stats for a specific player |
| `GET` | `/api/replays` | Available replay runs |
| `GET` | `/api/replay/:runId` | Full replay data for a run |
| `GET` | `/api/health` | Health check |

---

## Game Controls

| Key | Action |
|---|---|
| `Space` / `Up Arrow` / `W` | Jump (press again in air for double jump) |
| `Shift` / `Down Arrow` / `S` | Slide (also fast-falls in air) |
| `Right Arrow` / `D` | Dash (short speed burst, 0.5s cooldown) |
| `Left Arrow` / `A` | Slow down |
| `Escape` | Quit current run |

---

## Scoring

- **+1** per platform landed on
- **+10** per gift pickup collected
- Runs with score **< 12** are not counted (filters instant deaths)
- Score approximates distance in metres

Personal bests are tracked per epoch (competition round). The top 10 are stored on-chain via the Soroban contract.

---

## Wallet Integration

Players connect using [Freighter](https://www.freighter.app/) via the [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit). The wallet is used only to identify the player — no transactions are signed by the user. All on-chain submissions are made by the backend admin account.

Guest play is supported. Guest scores are tracked locally per browser session but do not appear on the leaderboard.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | [Vite](https://vitejs.dev/) + [TypeScript](https://www.typescriptlang.org/) + [Phaser 3](https://phaser.io/) |
| Backend | [Node.js](https://nodejs.org/) + [Express](https://expressjs.com/) + [SQLite](https://www.sqlite.org/) |
| Wallet | [Stellar Wallets Kit](https://github.com/Creit-Tech/Stellar-Wallets-Kit) + [Freighter](https://www.freighter.app/) |
| Smart Contract | [Soroban](https://soroban.stellar.org/) (Rust) |
| Chain | [Stellar](https://stellar.org/) Testnet |
| Deployment | [Fly.io](https://fly.io/) + Docker |

---

## Project Structure

```
santa-runner/
├── packages/
│   ├── simulation/          # Shared deterministic game logic
│   │   └── src/
│   │       ├── simulation.ts    # GameSimulation class
│   │       ├── constants.ts     # Physics constants
│   │       ├── rng.ts           # Seeded PRNG (xorshift128+)
│   │       └── fixed.ts         # Fixed-point math helpers
│   ├── frontend/            # Phaser 3 game client
│   │   └── src/
│   │       ├── main.ts          # Entry point, wallet UI
│   │       ├── wallet.ts        # Stellar wallet integration
│   │       ├── api.ts           # Backend API client
│   │       ├── ui.ts            # Leaderboard & stats modals
│   │       └── scenes/
│   │           └── GameScene.ts # Core game loop & rendering
│   └── backend/             # Express verification server
│       └── src/
│           ├── index.ts         # API routes & server setup
│           ├── verify.ts        # Score verification via replay
│           ├── store.ts         # In-memory + SQLite storage
│           ├── db.ts            # Database schema
│           ├── relayer.ts       # Soroban contract interaction
│           └── config.ts        # Environment variable config
├── contracts/
│   └── santa-runner/        # Soroban smart contract (Rust)
├── Dockerfile
├── fly.toml
└── docker-compose.yml
```
