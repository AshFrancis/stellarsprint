# Santa Runner

A web-based infinite runner game with on-chain verified scores on Stellar Soroban.

## Architecture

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

The key to anti-cheat is the **shared simulation package**. Both client and server run the exact same deterministic code, so the backend can replay any run and verify the score.

## Packages

- `packages/simulation` - Deterministic game simulation (shared between client/server)
- `packages/frontend` - Phaser 3 game client with Stellar wallet integration
- `packages/backend` - Express server for run verification
- `contracts/santa-runner` - Soroban smart contract for leaderboard & prizes

## Quick Start

```bash
# Install dependencies
pnpm install

# Build simulation package
pnpm --filter simulation build

# Run tests (verifies determinism)
pnpm -w run test

# Start backend (in one terminal)
pnpm --filter backend dev

# Start frontend (in another terminal)
pnpm --filter frontend dev
```

Open http://localhost:3000 to play.

## How It Works

### Determinism

The game uses:
- Fixed-point math (16.16 format) - no floating point
- Seeded PRNG (xorshift128+) - same seed = same level
- Fixed tick rate (60 ticks/sec) - no frame rate dependency
- Integer-only collision detection

### Run Flow

1. Player connects wallet, clicks Play
2. Backend generates `run_id` + random `seed`
3. Client runs game, records inputs each tick
4. On death, client submits `{ run_id, inputs, claimed_score }`
5. Backend replays with same seed + inputs
6. If `replayed_score === claimed_score`, submit to chain

### Anti-Cheat

| Threat | Mitigation |
|--------|------------|
| Modified client | Backend replay verification |
| Fake scores | Score derived from replay, not trusted |
| Input tampering | Replay catches invalid physics |
| RNG manipulation | Seed generated server-side |

## Development

### Testing Determinism

```bash
pnpm -w run test
```

This runs:
- Unit tests for simulation components
- Integration tests verifying client/server produce identical scores
- Stress tests with 10,000+ ticks

### Building

```bash
pnpm build
```

### Contract Deployment

```bash
cd contracts/santa-runner
stellar contract build
stellar contract deploy --wasm target/wasm32-unknown-unknown/release/santa_runner_contract.wasm --network testnet
```

## Controls

- **Space / Up Arrow** - Jump
- **Shift / Down Arrow** - Slide
- **Left/Right** - Minor adjustment (optional)

## Tech Stack

- Frontend: Vite + TypeScript + Phaser 3
- Backend: Node.js + Express
- Wallet: Stellar Wallets Kit
- Contract: Soroban (Rust)
- Chain: Stellar Testnet
