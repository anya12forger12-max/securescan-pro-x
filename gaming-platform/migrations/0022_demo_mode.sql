-- Demo mode: play-money wallet inside the provider.
--
-- The Aviator design documents describe demo play as the same engine and
-- fairness code with a play-money wallet: demo sessions never reach an
-- operator wallet, and demo data is excluded from reports and leaderboards.
-- The real wallet tables are never touched by this ledger; crash_bets.demo
-- marks a wager so every settlement path can route to the right one.

ALTER TABLE crash_bets
  ADD COLUMN IF NOT EXISTS demo boolean NOT NULL DEFAULT false;

-- Auto-bet sessions remember the mode they were started in so the tick loop
-- settles and checks balance against the same ledger.
ALTER TABLE crash_auto_sessions
  ADD COLUMN IF NOT EXISTS demo boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS crash_demo_wallets (
  user_id     text PRIMARY KEY,
  currency    text NOT NULL DEFAULT 'INR',
  balance     numeric(18,2) NOT NULL DEFAULT 10000 CHECK (balance >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The idempotency key is the same claim key the real ledger uses, so a replay
-- of a demo bet can never move play money twice.
CREATE TABLE IF NOT EXISTS crash_demo_transactions (
  idempotency_key text PRIMARY KEY,
  user_id         text NOT NULL,
  bet_id          uuid,
  round_id        uuid,
  kind            text NOT NULL CHECK (kind IN ('debit','credit','refund')),
  amount          numeric(18,2) NOT NULL CHECK (amount > 0),
  balance_after   numeric(18,2) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crash_demo_tx_user
  ON crash_demo_transactions (user_id, created_at DESC);

-- Reports scan real wagers only; the partial index keeps that filter cheap.
CREATE INDEX IF NOT EXISTS idx_crash_bets_real ON crash_bets (created_at DESC)
  WHERE demo = false;
