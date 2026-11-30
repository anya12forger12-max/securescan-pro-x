export interface User {
  id: string;
  username: string;
  email?: string;
  created_at?: string;
}

export interface AuthData {
  token: string;
  token_type: string;
  expires_in: number;
  user: User;
}

export interface WalletAccount {
  user_id: string;
  balance: string;
  updated_at: string | null;
}

export interface WalletTransaction {
  id: string;
  amount: string;
  type: string;
  reference: string;
  created_at: string;
}

export interface RealtimeEvent {
  seq: number;
  topic: string;
  payload: Record<string, unknown>;
  published_at: string;
}

export interface GameSession {
  id: string;
  game_type: string;
  host_id: string;
  status: string;
  created_at: string;
}

export interface GamePlayer {
  user_id: string;
  joined_at: string;
}

export interface CodenamesClue {
  id: string;
  game_id: string;
  spymaster_id: string;
  word: string;
  number: number;
  team: string | null;
  created_at: string;
}

export interface CodenamesGuess {
  id: string;
  game_id: string;
  user_id: string;
  username: string;
  word: string;
  team: string;
  outcome: "correct" | "wrong_team" | "neutral" | "assassin" | "invalid_word";
  clue_id: string | null;
  created_at: string;
}

export interface CodenamesReveal {
  game_id: string;
  word: string;
  team: string;
  revealed_by: string;
  revealed_at: string;
}

export interface CodenamesGame {
  id: string;
  session_id: string;
  status: "setup" | "active" | "ended";
  turn?: string;
  winner?: string | null;
  created_at?: string;
  clues?: CodenamesClue[];
  guesses?: CodenamesGuess[];
  revealed?: CodenamesReveal[];
}

export interface GinRummyGame {
  id: string;
  session_id: string;
  status: string;
  player1_id: string;
  player2_id: string | null;
  turn_user_id?: string | null;
  winner_id?: string | null;
  hand?: string[];
  opponent_card_count?: number;
  stock_count?: number;
  discard?: string[];
  melds?: string[][];
}

export interface PictionaryGuess {
  id: string;
  round_id: string;
  user_id: string;
  username?: string;
  // The service removes both fields from other players' guesses while the
  // word is still hidden, so they are optional on the client too.
  guess?: string;
  correct?: boolean;
  created_at?: string;
}

export interface PictionaryRound {
  id: string;
  session_id: string;
  drawer_id: string;
  status: string;
  winner_id?: string | null;
  length?: number;
  masked_word?: string;
  guesses?: PictionaryGuess[];
}

export interface ChatRoom {
  id: string;
  name: string;
  created_at?: string;
}

export interface ChatMessage {
  id: string;
  room?: string;
  room_name?: string;
  user_id?: string;
  username?: string;
  content: string;
  created_at: string;
}

export interface Tournament {
  id: string;
  gameType: string;
  title: string;
  maxPlayers: number;
  entryFee: string;
  prizePool: string;
  status: string;
  startsAt: string;
}

export interface Promotion {
  id: string;
  code: string;
  title: string;
  description: string;
  rewardAmount: string;
  claimed?: boolean;
  expiresAt?: string;
}

export interface LeaderboardEntry {
  user_id: string;
  username: string;
  score: number;
  game_type: string;
  rank?: number;
}

export interface AuditReport {
  valid: boolean;
  count: number;
  chain?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** Unified Aviator/crash game. Money fields stay strings, like the wallet. */
export interface CrashRound {
  id: string;
  status: "betting" | "running" | "finished" | "cancelled";
  seedHash: string;
  createdAt: string;
  startedAt: string | null;
  doublingSeconds?: number;
  maxMultiplier?: number;
  finishedAt?: string | null;
  crashPoint?: number | null;
  multiplier?: number | null;
  proof?: { valid: boolean } | null;
}

export interface CrashBet {
  id: string;
  round_id: string;
  amount: string;
  auto_cashout: string | null;
  cashout_at: string | null;
  payout: string | null;
  status: "pending" | "active" | "refunding" | "cashing_out" | "cashed_out" | "lost" | "cancelled" | "refunded";
  created_at: string;
  settled_at?: string | null;
}

export interface CrashState {
  round: CrashRound | null;
  myBet: CrashBet | null;
  history: CrashRound[];
}

export interface StrategyLabResult {
  strategy: string;
  finalBankroll: number;
  profit: number;
  maxDrawdown: number;
  busted: boolean;
}

export interface StrategyLabReport {
  seed: string;
  rounds: number;
  stake: number;
  target: number;
  paperOnly: boolean;
  note: string;
  results: StrategyLabResult[];
}

export type GameKind = "codenames" | "gin-rummy" | "pictionary" | "crash";
