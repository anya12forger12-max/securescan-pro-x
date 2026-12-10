#!/usr/bin/env node
/**
 * Sample operator wallet for contract testing (the "wallet mock server" from
 * the Aviator API design document, section 12).
 *
 * The provider calls these endpoints when OPERATOR_WALLET_URL is configured:
 *
 *   POST /wallet/balance   { txId, playerId, currency }
 *   POST /wallet/debit     { txId, playerId, currency, roundId, betId, amount }
 *   POST /wallet/credit    { txId, playerId, currency, roundId, betId, amount }
 *   POST /wallet/rollback  { txId, originalTxId, reason, currency }
 *
 * Every request is signed exactly like services/crash signs it:
 *
 *   raw = JSON.stringify({ ...payload, timestamp, nonce })
 *   x-signature = hex(hmac_sha256(OPERATOR_WALLET_SECRET, raw))
 *
 * and carries x-timestamp / x-nonce headers. Responses are signed the same way
 * over the exact response body text.
 *
 * Idempotency is per txId: a repeated txId returns the stored result and never
 * moves money twice. Rollback of an unknown debit succeeds, so a late debit
 * cannot be applied afterwards.
 *
 * This is a development fixture, not a production wallet: state is in memory
 * and every player starts with START_BALANCE play money.
 *
 * Usage:
 *   OPERATOR_WALLET_SECRET=<32+ chars> node scripts/operator-wallet-mock.js [port]
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";

const secret = process.env.OPERATOR_WALLET_SECRET;
if (!secret || secret.length < 32) {
  console.error("[wallet-mock] OPERATOR_WALLET_SECRET (32+ chars) is required");
  process.exit(1);
}
const port = Number(process.argv[2] ?? process.env.OPERATOR_WALLET_PORT ?? 4001);
const startBalance = Number(process.env.START_BALANCE ?? 1000);
const skewMs = Number(process.env.OPERATOR_TIMESTAMP_SKEW_MS ?? 60000);

const balances = new Map(); // playerId -> minor-unit-like number
const results = new Map(); // txId -> { status, txId, balance }
const debits = new Map(); // txId -> { playerId, amount, rolledBack }

const balanceOf = (playerId) => {
  if (!balances.has(playerId)) balances.set(playerId, startBalance);
  return balances.get(playerId);
};
const round2 = (value) => Math.round(value * 100) / 100;
const sign = (text) => createHmac("sha256", secret).update(text).digest("hex");

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, payload) {
  const text = JSON.stringify(payload);
  const timestamp = String(Date.now());
  res.writeHead(status, {
    "content-type": "application/json",
    "x-timestamp": timestamp,
    "x-signature": sign(text),
  });
  res.end(text);
}

const reject = (res, code, message) =>
  send(res, 400, { status: "ERROR", code, message });

function verified(raw, headers) {
  const timestamp = headers["x-timestamp"];
  const nonce = headers["x-nonce"];
  const supplied = headers["x-signature"];
  if (!timestamp || !nonce || !supplied) return { ok: false, code: "MISSING_SIGNATURE", message: "signed headers are required" };
  if (!/^\d{1,16}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > skewMs)
    return { ok: false, code: "STALE_TIMESTAMP", message: "timestamp outside the accepted skew" };
  const body = JSON.parse(raw);
  const signed = JSON.stringify({ ...body, timestamp, nonce });
  const expected = sign(signed);
  const a = Buffer.from(String(supplied).toLowerCase());
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b))
    return { ok: false, code: "INVALID_SIGNATURE", message: "signature does not match the signed body" };
  return { ok: true, body };
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST") return send(res, 405, { status: "ERROR", code: "METHOD_NOT_ALLOWED" });
  const raw = await readBody(req);
  let check;
  try {
    check = verified(raw, req.headers);
  } catch {
    return reject(res, "INVALID_JSON", "body is not valid JSON");
  }
  if (!check.ok) return reject(res, check.code, check.message);
  const body = check.body;
  const { txId } = body;
  if (!txId) return reject(res, "VALIDATION_FAILED", "txId is required");

  // Idempotent replay: the same txId always returns the original result.
  if (results.has(txId)) return send(res, 200, results.get(txId));

  if (req.url === "/wallet/balance") {
    const result = { status: "OK", txId, balance: round2(balanceOf(body.playerId)) };
    results.set(txId, result);
    return send(res, 200, result);
  }

  if (req.url === "/wallet/debit") {
    const amount = Number(body.amount);
    if (!body.playerId || !Number.isFinite(amount) || amount <= 0)
      return reject(res, "VALIDATION_FAILED", "playerId and a positive amount are required");
    const current = balanceOf(body.playerId);
    if (current < amount) return send(res, 409, { status: "ERROR", code: "INSUFFICIENT_FUNDS", txId });
    balances.set(body.playerId, round2(current - amount));
    debits.set(txId, { playerId: body.playerId, amount, rolledBack: false });
    const result = { status: "OK", txId, balance: round2(balanceOf(body.playerId)) };
    results.set(txId, result);
    return send(res, 200, result);
  }

  if (req.url === "/wallet/credit") {
    const amount = Number(body.amount);
    if (!body.playerId || !Number.isFinite(amount) || amount <= 0)
      return reject(res, "VALIDATION_FAILED", "playerId and a positive amount are required");
    balances.set(body.playerId, round2(balanceOf(body.playerId) + amount));
    const result = { status: "OK", txId, balance: round2(balanceOf(body.playerId)) };
    results.set(txId, result);
    return send(res, 200, result);
  }

  if (req.url === "/wallet/rollback") {
    const original = debits.get(body.originalTxId);
    if (!original) {
      // The debit may still arrive later: record the rollback so it cannot apply.
      const result = { status: "OK", txId, balance: null, note: "UNKNOWN_ORIGINAL" };
      results.set(txId, result);
      debits.set(body.originalTxId, { playerId: null, amount: 0, rolledBack: true });
      return send(res, 200, result);
    }
    if (!original.rolledBack && original.playerId) {
      balances.set(original.playerId, round2(balanceOf(original.playerId) + original.amount));
      original.rolledBack = true;
    }
    const result = {
      status: "OK", txId,
      balance: original.playerId ? round2(balanceOf(original.playerId)) : null,
    };
    results.set(txId, result);
    return send(res, 200, result);
  }

  return send(res, 404, { status: "ERROR", code: "NOT_FOUND" });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[wallet-mock] listening on http://127.0.0.1:${port}`);
});
