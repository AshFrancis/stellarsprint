#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, token, Address, BytesN, Env, String, Vec};

const MAX_LEADERBOARD_SIZE: u32 = 10;

// Emergency recovery address - hardcoded for safety
const PANIC_ADMIN: &str = "GDVJMSZXF4JFNTIDOK4QILBOZ4CDYBXOMF7DVRGGNKBSVND365HAFFIP";

// TTL constants for persistent storage (in ledgers, ~5s each)
const LEDGER_BUMP_AMOUNT: u32 = 518400; // ~30 days
const LEDGER_THRESHOLD: u32 = 120960;   // ~7 days

/// Game configuration (stored in instance storage)
#[contracttype]
#[derive(Clone)]
pub struct GameConfig {
    pub admin: Address,
    pub end_time: u64,
    pub token: Address,  // Token contract address (native XLM SAC)
    pub finalized: bool,
    pub paid_out: bool,
    pub round_id: u32,   // Current round number (starts at 1)
}

/// Single leaderboard entry
#[contracttype]
#[derive(Clone)]
pub struct LeaderboardEntry {
    pub player: Address,
    pub score: u64,
}

/// Storage keys
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    Leaderboard,
    PersonalBest(Address),
    RoundHistory(u32),    // Archived leaderboard for completed round
    RoundConfig(u32),     // Archived config for completed round
}

#[contract]
pub struct SantaRunnerContract;

#[contractimpl]
impl SantaRunnerContract {
    /// Initialize the competition
    /// - admin: The backend oracle address that can submit scores
    /// - end_time: Unix timestamp when competition ends
    /// - token: Token contract address for prize pool (native XLM SAC address)
    pub fn init(env: Env, admin: Address, end_time: u64, token: Address) {
        if env.storage().instance().has(&DataKey::Config) {
            panic!("Already initialized");
        }

        let config = GameConfig {
            admin,
            end_time,
            token,
            finalized: false,
            paid_out: false,
            round_id: 1,  // First round
        };

        env.storage().instance().set(&DataKey::Config, &config);

        // Initialize empty leaderboard in persistent storage
        let empty_leaderboard: Vec<LeaderboardEntry> = Vec::new(&env);
        env.storage().persistent().set(&DataKey::Leaderboard, &empty_leaderboard);
    }

    /// Submit a verified score (called by backend oracle)
    /// Only updates if it's a new personal best
    pub fn submit_score(env: Env, player: Address, score: u64) {
        let config: GameConfig = env.storage().instance().get(&DataKey::Config).unwrap();

        // Only admin can submit scores
        config.admin.require_auth();

        // Check competition is still open
        let now = env.ledger().timestamp();
        if now > config.end_time {
            panic!("Competition ended - call payout instead");
        }
        if config.finalized {
            panic!("Competition finalized");
        }

        // Update personal best if this score is higher
        let pb_key = DataKey::PersonalBest(player.clone());
        let current_best: u64 = env.storage()
            .persistent()
            .get(&pb_key)
            .unwrap_or(0);

        if score > current_best {
            env.storage().persistent().set(&pb_key, &score);
            env.storage().persistent().extend_ttl(&pb_key, LEDGER_THRESHOLD, LEDGER_BUMP_AMOUNT);
        }

        // Update leaderboard
        Self::update_leaderboard(&env, player, score);
    }

    /// Update leaderboard with new score
    fn update_leaderboard(env: &Env, player: Address, score: u64) {
        let mut leaderboard: Vec<LeaderboardEntry> = env
            .storage()
            .persistent()
            .get(&DataKey::Leaderboard)
            .unwrap_or(Vec::new(env));

        // Find if player already exists in leaderboard
        let mut existing_index: Option<u32> = None;
        for i in 0..leaderboard.len() {
            if leaderboard.get(i).unwrap().player == player {
                existing_index = Some(i);
                break;
            }
        }

        // If player exists, only update if new score is higher
        if let Some(idx) = existing_index {
            let existing = leaderboard.get(idx).unwrap();
            if score <= existing.score {
                return; // No update needed
            }
            // Remove existing entry (will re-insert at correct position)
            leaderboard.remove(idx);
        }

        // Find insertion point (descending order by score)
        let mut insert_at: u32 = leaderboard.len();
        for i in 0..leaderboard.len() {
            if score > leaderboard.get(i).unwrap().score {
                insert_at = i;
                break;
            }
        }

        // Only insert if within top 10
        if insert_at < MAX_LEADERBOARD_SIZE {
            let entry = LeaderboardEntry { player, score };
            leaderboard.insert(insert_at, entry);

            // Trim to max size
            while leaderboard.len() > MAX_LEADERBOARD_SIZE {
                leaderboard.pop_back();
            }

            env.storage().persistent().set(&DataKey::Leaderboard, &leaderboard);
            env.storage().persistent().extend_ttl(
                &DataKey::Leaderboard,
                LEDGER_THRESHOLD,
                LEDGER_BUMP_AMOUNT,
            );
        }
    }

    /// Award prizes to top 10 players. Callable by anyone after end_time.
    /// Distribution: 1st=40%, 2nd=20%, 3rd=10%, 4th-10th=~4.3% each
    pub fn payout(env: Env) {
        let mut config: GameConfig = env.storage().instance().get(&DataKey::Config).unwrap();

        let now = env.ledger().timestamp();
        if now <= config.end_time {
            panic!("Competition not ended yet");
        }
        if config.paid_out {
            panic!("Already paid out");
        }

        let leaderboard: Vec<LeaderboardEntry> = env
            .storage()
            .persistent()
            .get(&DataKey::Leaderboard)
            .unwrap_or(Vec::new(&env));

        if leaderboard.is_empty() {
            panic!("No participants");
        }

        // Mark as finalized and paid out atomically
        config.finalized = true;
        config.paid_out = true;
        env.storage().instance().set(&DataKey::Config, &config);

        // Get contract's token balance
        let token_client = token::Client::new(&env, &config.token);
        let contract_address = env.current_contract_address();
        let total_balance = token_client.balance(&contract_address);

        if total_balance == 0 {
            return; // Nothing to distribute
        }

        // Prize distribution in basis points (10000 = 100%)
        // 1st: 40%, 2nd: 20%, 3rd: 10%, 4th-10th: ~4.28% each
        let distribution: [i128; 10] = [4000, 2000, 1000, 428, 428, 428, 428, 428, 428, 432];

        let num_winners = leaderboard.len().min(10);

        for i in 0..num_winners {
            let entry = leaderboard.get(i).unwrap();
            let share = (total_balance * distribution[i as usize]) / 10000;

            if share > 0 {
                token_client.transfer(&contract_address, &entry.player, &share);
            }
        }
    }

    /// Get the full leaderboard (top 10)
    pub fn get_leaderboard(env: Env) -> Vec<LeaderboardEntry> {
        env.storage()
            .persistent()
            .get(&DataKey::Leaderboard)
            .unwrap_or(Vec::new(&env))
    }

    /// Get a player's personal best score
    pub fn get_personal_best(env: Env, player: Address) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::PersonalBest(player))
            .unwrap_or(0)
    }

    /// Get current leader (backwards compatible - returns top of leaderboard)
    pub fn get_leader(env: Env) -> (Address, u64) {
        let leaderboard: Vec<LeaderboardEntry> = env
            .storage()
            .persistent()
            .get(&DataKey::Leaderboard)
            .unwrap_or(Vec::new(&env));

        if leaderboard.is_empty() {
            panic!("No scores submitted");
        }

        let leader = leaderboard.get(0).unwrap();
        (leader.player, leader.score)
    }

    /// Get competition state
    pub fn get_state(env: Env) -> GameConfig {
        env.storage().instance().get(&DataKey::Config).unwrap()
    }

    /// Start a new round (admin only)
    /// - Archives current leaderboard to RoundHistory(current_round_id)
    /// - Archives current config to RoundConfig(current_round_id)
    /// - Clears current leaderboard
    /// - Increments round_id
    /// - Sets new end_time
    /// - Resets finalized/paid_out flags
    pub fn start_new_round(env: Env, new_end_time: u64) {
        let mut config: GameConfig = env.storage().instance().get(&DataKey::Config).unwrap();

        // Only admin can start new round
        config.admin.require_auth();

        // Must be paid out before starting new round
        if !config.paid_out {
            panic!("Must payout current round first");
        }

        // Archive current leaderboard (limit to top 100 to stay within tx size limits)
        let current_leaderboard = Self::get_leaderboard(env.clone());
        let max_archive = 100u32;
        let archive_count = core::cmp::min(current_leaderboard.len(), max_archive);
        let mut archived: Vec<LeaderboardEntry> = Vec::new(&env);
        for i in 0..archive_count {
            archived.push_back(current_leaderboard.get(i).unwrap());
        }
        env.storage().persistent().set(
            &DataKey::RoundHistory(config.round_id),
            &archived,
        );

        // Archive round config (snapshot of end_time, etc.)
        env.storage().persistent().set(
            &DataKey::RoundConfig(config.round_id),
            &config,
        );

        // Clear current leaderboard
        let empty: Vec<LeaderboardEntry> = Vec::new(&env);
        env.storage().persistent().set(&DataKey::Leaderboard, &empty);

        // Update config for new round
        config.round_id += 1;
        config.end_time = new_end_time;
        config.finalized = false;
        config.paid_out = false;
        env.storage().instance().set(&DataKey::Config, &config);

        // Note: PersonalBest entries remain but are overwritten when
        // players submit new scores in the new round
    }

    /// Get historical leaderboard for a specific completed round
    pub fn get_round_history(env: Env, round_id: u32) -> Vec<LeaderboardEntry> {
        env.storage()
            .persistent()
            .get(&DataKey::RoundHistory(round_id))
            .unwrap_or(Vec::new(&env))
    }

    /// Get historical config for a specific completed round
    pub fn get_round_config(env: Env, round_id: u32) -> Option<GameConfig> {
        env.storage().persistent().get(&DataKey::RoundConfig(round_id))
    }

    /// Upgrade the contract to a new WASM binary
    /// Can only be called by admin
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) {
        let config: GameConfig = env.storage().instance().get(&DataKey::Config).unwrap();
        config.admin.require_auth();

        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    /// Emergency function to recover all funds
    /// Can ONLY be called by the hardcoded panic admin address
    /// Returns all XLM to the panic admin
    pub fn panic_withdraw(env: Env) {
        // Parse the hardcoded panic admin address
        let panic_admin = Address::from_string(&String::from_str(&env, PANIC_ADMIN));

        // Require authorization from panic admin
        panic_admin.require_auth();

        // Get config to access token address
        let config: GameConfig = env.storage().instance().get(&DataKey::Config).unwrap();

        // Get contract's entire token balance
        let token_client = token::Client::new(&env, &config.token);
        let contract_address = env.current_contract_address();
        let balance = token_client.balance(&contract_address);

        // Transfer everything to panic admin
        if balance > 0 {
            token_client.transfer(&contract_address, &panic_admin, &balance);
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::Env;

    fn create_token(env: &Env) -> Address {
        // Create a mock token address for testing
        Address::generate(env)
    }

    #[test]
    fn test_init() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;

        client.init(&admin, &end_time, &token);

        let state = client.get_state();
        assert_eq!(state.admin, admin);
        assert_eq!(state.end_time, end_time);
        assert_eq!(state.token, token);
        assert!(!state.finalized);
        assert!(!state.paid_out);
    }

    #[test]
    fn test_submit_and_leaderboard() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);
        let player3 = Address::generate(&env);

        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        // Submit scores
        client.submit_score(&player1, &100);
        client.submit_score(&player2, &150);
        client.submit_score(&player3, &50);

        // Check leaderboard order (descending)
        let leaderboard = client.get_leaderboard();
        assert_eq!(leaderboard.len(), 3);
        assert_eq!(leaderboard.get(0).unwrap().player, player2);
        assert_eq!(leaderboard.get(0).unwrap().score, 150);
        assert_eq!(leaderboard.get(1).unwrap().player, player1);
        assert_eq!(leaderboard.get(1).unwrap().score, 100);
        assert_eq!(leaderboard.get(2).unwrap().player, player3);
        assert_eq!(leaderboard.get(2).unwrap().score, 50);

        // Player1 improves their score
        client.submit_score(&player1, &200);

        let leaderboard = client.get_leaderboard();
        assert_eq!(leaderboard.len(), 3);
        assert_eq!(leaderboard.get(0).unwrap().player, player1);
        assert_eq!(leaderboard.get(0).unwrap().score, 200);
    }

    #[test]
    fn test_personal_best() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let player = Address::generate(&env);

        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        // Initial personal best is 0
        assert_eq!(client.get_personal_best(&player), 0);

        // Submit score
        client.submit_score(&player, &100);
        assert_eq!(client.get_personal_best(&player), 100);

        // Lower score doesn't update personal best
        client.submit_score(&player, &50);
        assert_eq!(client.get_personal_best(&player), 100);

        // Higher score updates personal best
        client.submit_score(&player, &150);
        assert_eq!(client.get_personal_best(&player), 150);
    }

    #[test]
    fn test_leaderboard_max_10() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        // Submit 15 players
        for i in 0..15 {
            let player = Address::generate(&env);
            client.submit_score(&player, &((i + 1) * 10));
        }

        // Leaderboard should only have top 10
        let leaderboard = client.get_leaderboard();
        assert_eq!(leaderboard.len(), 10);

        // Top score should be 150 (15th player)
        assert_eq!(leaderboard.get(0).unwrap().score, 150);
        // 10th place should be 60 (6th player)
        assert_eq!(leaderboard.get(9).unwrap().score, 60);
    }

    #[test]
    fn test_get_leader_backwards_compatible() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let player1 = Address::generate(&env);
        let player2 = Address::generate(&env);

        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        client.submit_score(&player1, &100);
        client.submit_score(&player2, &200);

        let (leader, score) = client.get_leader();
        assert_eq!(leader, player2);
        assert_eq!(score, 200);
    }

    #[test]
    #[should_panic(expected = "Competition not ended yet")]
    fn test_payout_before_end() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        client.payout(); // Should panic
    }

    #[test]
    #[should_panic(expected = "Competition ended")]
    fn test_submit_after_end() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let player = Address::generate(&env);
        let end_time = env.ledger().timestamp() + 3600;
        client.init(&admin, &end_time, &token);

        // Fast forward past end time
        env.ledger().set_timestamp(end_time + 1);

        client.submit_score(&player, &100); // Should panic
    }

    // Note: payout with actual token transfer would require a full token contract setup
    // The payout function calls token_client.balance() which will fail with a mock token
    // So we skip the full payout test in unit tests - it should be tested in integration tests

    #[test]
    fn test_round_id_initialized() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;

        client.init(&admin, &end_time, &token);

        let state = client.get_state();
        assert_eq!(state.round_id, 1);
    }

    #[test]
    #[should_panic(expected = "Must payout current round first")]
    fn test_start_new_round_without_payout() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;

        client.init(&admin, &end_time, &token);

        // Try to start new round without payout - should panic
        let new_end_time = env.ledger().timestamp() + 7200;
        client.start_new_round(&new_end_time);
    }

    #[test]
    fn test_get_round_history_empty() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;

        client.init(&admin, &end_time, &token);

        // Round 1 history doesn't exist yet (not archived)
        let history = client.get_round_history(&1);
        assert!(history.is_empty());
    }

    #[test]
    fn test_get_round_config_none() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register_contract(None, SantaRunnerContract);
        let client = SantaRunnerContractClient::new(&env, &contract_id);

        let admin = Address::generate(&env);
        let token = create_token(&env);
        let end_time = env.ledger().timestamp() + 3600;

        client.init(&admin, &end_time, &token);

        // Round 1 config doesn't exist in history yet (only archived after new round)
        let config = client.get_round_config(&1);
        assert!(config.is_none());
    }
}
