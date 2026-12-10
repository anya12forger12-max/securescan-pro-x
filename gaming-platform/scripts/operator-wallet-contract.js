#!/usr/bin/env node
/**
 * Contract test for the operator wallet integration (API design document,
 * section 12). It starts scripts/operator-wallet-mock.js on a random port and
 * exercises the behaviours an operator wallet must guarantee:
 *
 *   - signed debit / credit / balance calls succeed
 *   - a repeated txId returns the original result and never moves money twice
 *   - rollback restores a debit, and rollback of an unknown debit still succeeds
 *   - an invalid signature or stale timestamp is rejected
 *
 * Usage: node scripts/operator-wallet-contract.js
 */

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const secret = randomBytes(32).toString("hex");
const port = 4100 + Math.floor(Math.random() * 800);
const base = `http://127.0.0.1:${port}`;
const mock = spawn(process.execPath, [fileURLToPath(new URL("./operator-wallet-mock.js", import.meta.url)), String(port)], {
  env: { ...process.env, OPERATOR_WALLET_SECRET: secret, START_BALANCE: "1000" },
  stdio: ["ignore", "pipe", "inherit"],
});

const results = [];
const check = (label, ok, detail) => {
  results.push({ label, ok, detail });
  console.log(`[contract] ${ok ? "PASS" : "FAIL"} ${label}${ok ? "" : ` :: ${JSON.stringify(detail)}`}`);
};

async function call(endpoint, payload, { tamperSignature = false, timestamp = String(Date.now()) } = {}) {
  const nonce = randomUUID();
  const raw = JSON.stringify({ ...payload, timestamp, nonce });
  const signature = tamperSignature
    ? "0".repeat(64)
    : createHmac("sha256", secret).update(raw).digest("hex");
  const res = await fetch(`${base}${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-timestamp": timestamp, "x-nonce": nonce, "x-signature": signature },
    body: raw,
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, text };
}

try {
  // Wait for the mock to listen.
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/wallet/balance`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }

  const player = "player_contract";
  const debitTx = randomUUID();
  const debit = await call("/wallet/debit", { txId: debitTx, playerId: player, currency: "INR", roundId: "r1", betId: "b1", amount: "100.00" });
  check("debit accepted", debit.status === 200 && debit.body.status === "OK" && debit.body.balance === 900, debit.body);

  const replay = await call("/wallet/debit", { txId: debitTx, playerId: player, currency: "INR", roundId: "r1", betId: "b1", amount: "100.00" });
  check("duplicate txId is idempotent (no double debit)", replay.body.balance === 900 && replay.body.txId === debitTx, replay.body);

  const creditTx = randomUUID();
  const credit = await call("/wallet/credit", { txId: creditTx, playerId: player, currency: "INR", roundId: "r1", betId: "b1", amount: "194.00" });
  check("credit accepted", credit.status === 200 && credit.body.balance === 1094, credit.body);

  const rollbackTx = randomUUID();
  const rollback = await call("/wallet/rollback", { txId: rollbackTx, originalTxId: debitTx, reason: "ROUND_VOIDED", currency: "INR" });
  check("rollback restores the debit", rollback.status === 200 && rollback.body.balance === 1194, rollback.body);

  const unknownRollback = await call("/wallet/rollback", { txId: randomUUID(), originalTxId: randomUUID(), reason: "ROUND_VOIDED", currency: "INR" });
  check("rollback of unknown debit succeeds", unknownRollback.status === 200 && unknownRollback.body.status === "OK", unknownRollback.body);

  const forged = await call("/wallet/credit", { txId: randomUUID(), playerId: player, currency: "INR", amount: "9999.00" }, { tamperSignature: true });
  check("invalid signature rejected", forged.status === 400 && forged.body.code === "INVALID_SIGNATURE", forged.body);

  const stale = await call("/wallet/credit", { txId: randomUUID(), playerId: player, currency: "INR", amount: "1.00" }, { timestamp: String(Date.now() - 3600000) });
  check("stale timestamp rejected", stale.status === 400 && stale.body.code === "STALE_TIMESTAMP", stale.body);

  const failed = results.filter((r) => !r.ok).length;
  console.log(`[contract] ${results.length - failed}/${results.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
} finally {
  mock.kill("SIGTERM");
}
