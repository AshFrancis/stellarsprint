#!/bin/bash
# Admin script for Santa Runner contract management
# Usage:
#   ./scripts/admin.sh get-state
#   ./scripts/admin.sh start-new-round <days_until_end>
#   ./scripts/admin.sh payout
#   ./scripts/admin.sh get-leaderboard
#   ./scripts/admin.sh get-round-history <round_id>

set -e

# Load environment variables
if [ -f .env ]; then
  source .env
fi

# Configuration
NETWORK="${NETWORK:-testnet}"
CONTRACT_ID="${CONTRACT_ID:-}"
ADMIN_SECRET="${ADMIN_SECRET:-}"

# Validate required env vars
if [ -z "$CONTRACT_ID" ]; then
  echo "Error: CONTRACT_ID not set. Set it in .env or as environment variable."
  exit 1
fi

if [ -z "$ADMIN_SECRET" ]; then
  echo "Error: ADMIN_SECRET not set. Set it in .env or as environment variable."
  exit 1
fi

# Helper function to invoke contract
invoke() {
  stellar contract invoke \
    --network "$NETWORK" \
    --source "$ADMIN_SECRET" \
    --id "$CONTRACT_ID" \
    -- "$@"
}

# Read-only call (doesn't need admin key, but we use it anyway)
read_contract() {
  stellar contract invoke \
    --network "$NETWORK" \
    --source "$ADMIN_SECRET" \
    --id "$CONTRACT_ID" \
    --is-view \
    -- "$@"
}

case "$1" in
  get-state)
    echo "Fetching contract state..."
    read_contract get_state
    ;;

  get-leaderboard)
    echo "Fetching leaderboard..."
    read_contract get_leaderboard
    ;;

  get-round-history)
    if [ -z "$2" ]; then
      echo "Usage: $0 get-round-history <round_id>"
      exit 1
    fi
    echo "Fetching round $2 history..."
    read_contract get_round_history --round_id "$2"
    ;;

  get-round-config)
    if [ -z "$2" ]; then
      echo "Usage: $0 get-round-config <round_id>"
      exit 1
    fi
    echo "Fetching round $2 config..."
    read_contract get_round_config --round_id "$2"
    ;;

  payout)
    echo "Triggering payout..."
    invoke payout
    echo "Payout triggered!"
    ;;

  start-new-round)
    if [ -z "$2" ]; then
      echo "Usage: $0 start-new-round <days_until_end>"
      echo "Example: $0 start-new-round 7  (starts new round ending in 7 days)"
      exit 1
    fi

    DAYS=$2
    # Calculate end time as Unix timestamp
    if [[ "$OSTYPE" == "darwin"* ]]; then
      # macOS
      END_TIME=$(date -v "+${DAYS}d" +%s)
    else
      # Linux
      END_TIME=$(date -d "+${DAYS} days" +%s)
    fi

    echo "Starting new round..."
    echo "  End time: $(date -r $END_TIME 2>/dev/null || date -d @$END_TIME) (Unix: $END_TIME)"
    invoke start_new_round --new_end_time "$END_TIME"
    echo "New round started!"
    ;;

  topup)
    if [ -z "$2" ]; then
      echo "Usage: $0 topup <xlm_amount>"
      echo "Example: $0 topup 100  (sends 100 XLM to contract)"
      exit 1
    fi

    AMOUNT=$2
    echo "Sending $AMOUNT XLM to contract $CONTRACT_ID..."
    stellar tx new payment \
      --network "$NETWORK" \
      --source "$ADMIN_SECRET" \
      --destination "$CONTRACT_ID" \
      --asset native \
      --amount "$AMOUNT" \
      | stellar tx sign \
        --network "$NETWORK" \
        --source "$ADMIN_SECRET" \
      | stellar tx send \
        --network "$NETWORK"
    echo "Prize pool topped up with $AMOUNT XLM!"
    ;;

  *)
    echo "Santa Runner Admin Script"
    echo ""
    echo "Usage: $0 <command> [args]"
    echo ""
    echo "Commands:"
    echo "  get-state              Get current contract state"
    echo "  get-leaderboard        Get current leaderboard"
    echo "  get-round-history <id> Get leaderboard for past round"
    echo "  get-round-config <id>  Get config for past round"
    echo "  payout                 Trigger payout (after round ends)"
    echo "  start-new-round <days> Start new round ending in N days"
    echo "  topup <xlm>            Top up prize pool with XLM"
    echo ""
    echo "Environment variables (or set in .env):"
    echo "  CONTRACT_ID   - The contract address"
    echo "  ADMIN_SECRET  - Admin wallet secret key"
    echo "  NETWORK       - Network to use (default: testnet)"
    ;;
esac
