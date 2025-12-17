# Santa Runner – Spec v1

## 1. Overview
Santa Runner is a **web‑based infinite runner** game where players control Santa sprinting across snowy rooftops. Scores are verifiable, deterministic, and recorded on-chain using **Stellar Soroban**. Randomness is sourced from **drand**, and anti‑cheat is enforced via authoritative backend replay.

Core goals:
- Fully web-based (no native targets)
- Pixel / low‑poly aesthetic
- Wallet-based identity (Stellar Wallets Kit)
- Deterministic, replayable runs
- Backend-verified scores
- On-chain prize pool & winner payout

---

## 2. Architecture

### Components
- **Frontend (Web)**
  - Phaser 3 game client
  - Stellar Wallets Kit (login & identity)
  - Deterministic game simulation

- **Backend (Verifier / Oracle)**
  - Issues run configs
  - Replays runs headlessly
  - Verifies scores
  - Submits Soroban transactions

- **Soroban Smart Contract**
  - Holds prize funds
  - Tracks leaderboard winner
  - Enforces competition window

- **Randomness Source**
  - drand Quicknet (public randomness)

---

## 3. Identity & Auth

### Wallet Login
- User connects via **Stellar Wallets Kit**
- Frontend obtains:
  - `player_pubkey`
- Backend issues:
  - short‑lived `session_token` bound to pubkey

No private keys ever touch backend.

---

## 4. Game Determinism Model

Each run is fully determined by:
- `game_version`
- `seed`
- player input stream

### Seed Derivation

At run start:
```
seed = H(
  drand_round ||
  drand_signature ||
  player_pubkey ||
  run_id ||
  game_version
)
```

This seed drives:
- rooftop spacing
- gaps
- obstacles
- pickups
- cosmetic variations

### Simulation Rules
- Fixed tick rate (e.g. 60 ticks/sec)
- Fixed-point or integer math (no floats)
- Deterministic RNG (e.g. xorshift / splitmix)
- No reliance on wall‑clock time

---

## 5. Run Lifecycle

### 5.1 Start Run
Frontend requests:
```
POST /run/start
```

Backend returns:
- `run_id`
- `drand_round`
- `drand_signature`
- `game_version`
- `seed`
- `tick_rate`

Frontend verifies drand signature client‑side.

---

### 5.2 During Run

Client simulates locally and records **inputs only**, not positions.

#### Input Encoding
- Each tick records bitflags:
  - LEFT
  - RIGHT
  - JUMP
  - SLIDE

- Inputs are RLE-compressed:
```
[ {input: RIGHT, ticks: 120}, {input: JUMP, ticks: 5}, ... ]
```

#### Input Hash Chain (Anti‑tamper)
```
h0 = H(run_id || seed)
h_{n+1} = H(h_n || input_bits_n)
```

Final hash is submitted with the run.

---

### 5.3 End Run Submission

Client submits:
```
POST /run/submit
```
Payload:
- `run_id`
- `player_pubkey`
- `final_score`
- `total_ticks`
- `inputs_blob`
- `input_hash_final`

---

## 6. Backend Verification

Backend replays the run using:
- same `seed`
- same `game_version`
- same `inputs_blob`

### Validation Checks
- replayed score == submitted score
- tick count within bounds
- no impossible physics states
- no overflow / NaN conditions
- input hash chain matches

If **any check fails → reject run**.

---

## 7. Oracle → On‑Chain Submission

On success, backend submits a Soroban tx:
```
submit_score(
  player,
  run_id,
  score,
  drand_round,
  game_version,
  transcript_hash
)
```

Where:
```
transcript_hash = H(seed || inputs_blob || score || game_version)
```

The backend is an **oracle**, but verification logic is open-source.

---

## 8. Smart Contract Design

### Storage
- `admin: Address`
- `start_time: u64`
- `end_time: u64`
- `game_version: u32`
- `leader: Address`
- `leader_score: u64`
- `leader_run_id: Bytes32`
- `finalized: bool`

Funds are held directly by the contract.

---

### Methods

#### `init(admin, start_time, end_time, game_version)`
Initializes competition.

#### `submit_score(player, run_id, score, …)`
- callable only during window
- updates leader if `score > leader_score`

#### `finalize()`
- callable after `end_time`
- locks leaderboard

#### `claim_prize()`
- winner-only
- transfers entire balance

---

## 9. Competition Rules

- Only highest score wins
- Ties: earliest valid submission wins
- Unlimited attempts (rate-limited off-chain)
- Backend may reject suspicious patterns

---

## 10. Anti‑Cheat Summary

| Threat | Mitigation |
|------|-----------|
| Modified client | Backend replay |
| RNG manipulation | drand seed |
| Input editing | Hash chain |
| Physics hacks | Deterministic server sim |
| Replay farming | Rate limits |

This is **oracle-secured**, not trustless.

---

## 11. Tech Stack

- Frontend: Vite + TypeScript + Phaser 3
- Backend: Node.js (or Rust) deterministic verifier
- Randomness: drand Quicknet
- Wallets: Stellar Wallets Kit
- Chain: Stellar Soroban (Protocol ≥ 25)

---

## 12. Non‑Goals (v1)

- Zero‑knowledge proofs
- Fully trustless verification
- Native builds
- Multiplayer / PvP

---

## 13. Future Extensions (v2+)

- Fraud‑proof challenge window
- Multiple game modes
- NFT cosmetics
- Weekly seasons
- zk replay proofs

---

**Spec Version:** v1
**Status:** Draft

