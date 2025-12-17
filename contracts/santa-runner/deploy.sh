#!/bin/bash
set -e

# Santa Runner Contract Deployment Script
# Deploys to Stellar Testnet

NETWORK="testnet"
ADMIN_ALIAS="admin-deployer"

# Get native XLM Stellar Asset Contract address for the network
XLM_SAC=$(stellar contract id asset --asset native --network $NETWORK)

# Competition duration in minutes (default 20)
DURATION_MINUTES=${1:-20}

echo "🎅 Santa Runner Contract Deployment"
echo "===================================="
echo ""

# Get admin address
ADMIN_ADDRESS=$(stellar keys address $ADMIN_ALIAS)
ADMIN_SECRET=$(stellar keys show $ADMIN_ALIAS)
echo "📋 Admin Address: $ADMIN_ADDRESS"

# Calculate end time (current time + duration)
CURRENT_TIME=$(date +%s)
END_TIME=$((CURRENT_TIME + DURATION_MINUTES * 60))
END_TIME_ISO=$(date -u -r $END_TIME +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || date -u -d "@$END_TIME" +"%Y-%m-%dT%H:%M:%SZ")

echo "⏰ Competition ends: $END_TIME_ISO (Unix: $END_TIME)"
echo "⏱️  Duration: $DURATION_MINUTES minutes"
echo ""

# Build contract
echo "🔨 Building contract..."
stellar contract build
echo "✅ Build complete"
echo ""

# Deploy contract
echo "🚀 Deploying contract to $NETWORK..."
CONTRACT_ID=$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/santa_runner_contract.wasm \
  --source $ADMIN_ALIAS \
  --network $NETWORK)

echo "✅ Contract deployed!"
echo "📝 Contract ID: $CONTRACT_ID"
echo ""

# Initialize contract
echo "🎄 Initializing contract..."
stellar contract invoke \
  --id $CONTRACT_ID \
  --source $ADMIN_ALIAS \
  --network $NETWORK \
  -- \
  init \
  --admin $ADMIN_ADDRESS \
  --end_time $END_TIME \
  --token $XLM_SAC

echo "✅ Contract initialized!"
echo ""

# Verify state
echo "🔍 Verifying contract state..."
stellar contract invoke \
  --id $CONTRACT_ID \
  --source $ADMIN_ALIAS \
  --network $NETWORK \
  -- \
  get_state

echo ""
echo "===================================="
echo "🎉 Deployment Complete!"
echo "===================================="
echo ""
echo "Contract ID: $CONTRACT_ID"
echo "Admin Address: $ADMIN_ADDRESS"
echo "Admin Secret: $ADMIN_SECRET"
echo "End Time: $END_TIME_ISO"
echo ""
echo "📝 Add these to your backend .env file:"
echo ""
echo "ENABLE_CHAIN_SUBMISSION=true"
echo "SOROBAN_RPC_URL=https://soroban-testnet.stellar.org"
echo "STELLAR_NETWORK=Test SDF Network ; September 2015"
echo "CONTRACT_ID=$CONTRACT_ID"
echo "ADMIN_SECRET=$ADMIN_SECRET"
echo "COMPETITION_END=$END_TIME_ISO"
echo "PRIZE_POOL=10000 XLM"
echo ""
echo "💰 To fund the prize pool, send XLM to the contract:"
echo "   Contract Address: $CONTRACT_ID"
echo ""
