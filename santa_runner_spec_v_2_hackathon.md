# Santa Runner – Hackathon Spec v2

## 1. Overview

Santa Runner is a **web-based infinite runner** where Santa sprints across snowy rooftops. Scores are verified by backend replay and recorded on-chain via **Stellar Soroban**.

**Hackathon goals:**
- Playable game in browser
- Wallet-based identity (Stellar)
- Deterministic runs (client + server use same simulation)
- Backend-verified scores
- On-chain leaderboard + prize payout

---

## 2. Architecture

```
┌─────────────┐      ┌─────────────┐      ┌─────────────┐
│   Frontend  │ ←──→ │   Backend   │ ←──→ │  Soroban    │
│  (Phaser)   │      │  (Verifier) │      │  Contract   │
└─────────────┘      └─────────────┘      └─────────────┘
```

- **Frontend**: Phaser 3 game + Stellar Wallets Kit
- **Backend**: Issues seeds, replays runs, submits scores to chain
- **Contract**: Holds prize pool, tracks leader, pays winner

---

## 3. Identity

Player connects wallet via Stellar Wallets Kit. Frontend obtains `player_pubkey`. That's the only identity needed.

No session tokens. No signatures required from player.

---

## 4. Determinism

Each run is fully determined by:
- `seed` (32 bytes)
- `inputs` (array of per-tick input states)

### Rules
- Fixed tick rate: **60 ticks/sec**
- Integer math only (no floats)
- Deterministic RNG: seeded xorshift or splitmix
- No wall-clock dependencies

### What the seed controls
- Rooftop positions and gaps
- Obstacle placement
- Pickup spawns

---

## 5. Run Lifecycle

### 5.1 Start Run

```
POST /run/start
Body: { player_pubkey }

Response: {
  run_id,
  seed
}
```

Backend generates `seed = randomBytes(32)` and stores `{ run_id, seed, player_pubkey }`.

### 5.2 Gameplay

Client runs simulation at 60 ticks/sec. Each tick, record input state:

```typescript
type Input = {
  left: boolean;
  right: boolean;
  jump: boolean;
  slide: boolean;
};

// inputs[tick] = input state at that tick
```

No compression. Just an array.

### 5.3 Submit Run

```
POST /run/submit
Body: {
  run_id,
  player_pubkey,
  inputs: Input[],
  claimed_score: number
}
```

### 5.4 Backend Verification

Backend:
1. Looks up stored `seed` for `run_id`
2. Replays simulation with `seed` + `inputs`
3. If `replayed_score === claimed_score` → submit to chain
4. If mismatch → reject

---

## 6. Smart Contract

### Storage
```rust
admin: Address        // backend oracle
end_time: u64         // competition end timestamp
leader: Address       // current winner
leader_score: u64     // highest score
finalized: bool       // locked after end
```

### Methods

#### `init(admin, end_time)`
Initialize competition. Called once.

#### `submit_score(player: Address, score: u64)`
- Caller must be `admin`
- Must be before `end_time`
- Updates leader if `score > leader_score`

#### `finalize()`
- Callable by anyone after `end_time`
- Sets `finalized = true`

#### `claim_prize()`
- Caller must be `leader`
- Must be `finalized`
- Transfers contract balance to leader

---

## 7. Game Design (Minimal)

### Mechanics
- Santa runs right automatically (increasing speed over time)
- **Jump**: clear gaps and obstacles
- **Slide**: pass under low obstacles
- LEFT/RIGHT: minor lane adjustment (optional for v1)

### Scoring
- +1 per rooftop landed
- +10 per pickup collected
- Death on: fall in gap, hit obstacle

### Visuals
- Pixel art or low-poly
- Snowy rooftops, night sky
- Simple parallax background

---

## 8. Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | Vite + TypeScript + Phaser 3 |
| Wallet | Stellar Wallets Kit |
| Backend | Node.js + Express |
| Simulation | Shared TypeScript module |
| Contract | Soroban (Rust) |
| Chain | Stellar Testnet |

### Key: Shared Simulation

The game simulation logic must be **identical** between client and server. Extract into a shared module:

```
/packages
  /simulation   ← pure deterministic logic
  /frontend     ← imports simulation
  /backend      ← imports simulation
```

---

## 9. API Summary

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/run/start` | POST | Get run_id + seed |
| `/run/submit` | POST | Submit inputs for verification |
| `/leaderboard` | GET | Current leader (optional, can query chain) |

---

## 10. What's Deferred

Not in hackathon scope:
- drand randomness oracle
- Input hash chains
- Rate limiting
- Session tokens
- Multiple game versions
- Fraud proofs
- ZK anything

---

## 11. Demo Flow

1. Player visits site, connects Freighter wallet
2. Clicks "Play" → backend issues seed
3. Plays until death
4. Score submitted → backend replays → score goes on-chain
5. Leaderboard shows current leader
6. After competition ends, winner claims prize

---

**Spec Version:** v2-hackathon
**Status:** Simplified for hackathon
