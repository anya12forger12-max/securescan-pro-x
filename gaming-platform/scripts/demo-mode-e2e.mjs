/**
 * End-to-end demo-mode test against a running local stack.
 *
 * Proves the Aviator demo-mode contract:
 *   - an operator launch in demo mode issues a token carrying `mode: demo`
 *   - the gateway forwards it and /v1/me shows the play-money balance
 *   - a demo bet debits ONLY crash_demo_wallets, never the real wallet
 *   - a demo cash-out credits ONLY the demo ledger
 *   - the operator bets report excludes demo wagers
 *   - a real launch still has no demo claim
 *
 * Usage:
 *   OPERATOR_API_KEY=... OPERATOR_API_SECRET=... npm run demo:e2e
 */

import { randomBytes, randomUUID } from "node:crypto";
import { operatorSignature } from "../services/crash/operator-auth.js";

const base = process.env.GATEWAY_URL ?? "http://127.0.0.1:3000";
const apiKey = process.env.OPERATOR_API_KEY;
const apiSecret = process.env.OPERATOR_API_SECRET;
if (!apiKey || !apiSecret) { console.log("MISSING_OPERATOR_CREDS"); process.exit(1); }

const results = [];
const check = (label, ok, detail) => {
  results.push(ok);
  console.log(`[demo] ${ok ? "PASS" : "FAIL"} ${label}${ok ? "" : ` :: ${JSON.stringify(detail).slice(0, 300)}`}`);
};

async function http(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

function operatorHeaders(method, route, params, query, bodyObj) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = randomUUID();
  const signature = operatorSignature(apiSecret, { method, route, params, query, body: bodyObj, ts, nonce });
  return { "content-type": "application/json", "x-api-key": apiKey, "x-ts": String(ts), "x-nonce": nonce, "x-signature-v2": signature };
}

async function operatorCall(method, route, params, query, bodyObj) {
  const path = route.replace(":playerId", params.playerId ?? "");
  const qs = new URLSearchParams(query).toString();
  const res = await fetch(base + path + (qs ? `?${qs}` : ""), {
    method,
    headers: operatorHeaders(method, route, params, query, bodyObj),
    body: method === "GET" ? undefined : JSON.stringify(bodyObj ?? {}),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

// --- register a player -------------------------------------------------------
const suffix = randomBytes(5).toString("hex");
const register = await http("POST", "/v1/auth/register", {
  body: { username: `demo_${suffix}`, email: `demo_${suffix}@example.invalid`, password: `Demo-${suffix}-${randomBytes(6).toString("hex")}` },
});
const playerId = register.body?.data?.user?.id ?? register.body?.data?.userId ?? register.body?.user?.id;
check("player registered", register.status === 201 && Boolean(playerId), register.body);
if (!playerId) { console.log(`[demo] ${results.filter(Boolean).length}/${results.length} checks passed`); process.exit(1); }

// --- demo launch -------------------------------------------------------------
const demoLaunch = await operatorCall("POST", "/v1/operator/launch", {}, {}, {
  operatorId: "op_test", playerId, currency: "INR", mode: "demo", language: "en",
});
const demoUrl = demoLaunch.body?.data?.launchUrl ?? "";
const demoToken = new URL(demoUrl, base).searchParams.get("token");
check("demo launch issued a token", (demoLaunch.status === 200 || demoLaunch.status === 201) && Boolean(demoToken), demoLaunch.body);
check("demo launch URL carries the mode hint", demoUrl.includes("mode=demo"), demoUrl);

// The demo claim is inside the token; decode the payload (not a trust check,
// just to prove auth put the whitelisted claim there).
const claims = JSON.parse(Buffer.from(demoToken.split(".")[1], "base64url").toString("utf8"));
check("token carries mode=demo", claims.mode === "demo", claims);

const demoMe = await http("GET", "/v1/me", { token: demoToken });
const demoBalance0 = Number(demoMe.body?.data?.balance?.amount);
check("demo balance starts at the play-money allowance", demoMe.status === 200 && demoBalance0 === 10000, demoMe.body);

// --- real launch has no demo claim -------------------------------------------
const realLaunch = await operatorCall("POST", "/v1/operator/launch", {}, {}, {
  operatorId: "op_test", playerId, currency: "INR", mode: "real", language: "en",
});
const realToken = new URL(realLaunch.body?.data?.launchUrl ?? "", base).searchParams.get("token");
const realClaims = JSON.parse(Buffer.from(realToken.split(".")[1], "base64url").toString("utf8"));
check("real launch token has no demo claim", realClaims.mode === undefined, realClaims);

// --- place a demo bet in a betting round -------------------------------------
let round = null;
for (let i = 0; i < 40; i++) {
  const current = await http("GET", "/v1/crash/rounds/current");
  const r = current.body?.data?.round;
  if (r?.status === "betting") { round = r; break; }
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
check("found a betting round", Boolean(round), round);
if (!round) { console.log(`[demo] ${results.filter(Boolean).length}/${results.length} checks passed`); process.exit(1); }

const bet = await http("POST", `/v1/crash/rounds/${round.id}/bets`, { token: demoToken, body: { amount: 100, panel: 1 } });
check("demo bet accepted", bet.status === 201 || bet.status === 200, bet.body);

const demoMe2 = await http("GET", "/v1/me", { token: demoToken });
const demoBalance1 = Number(demoMe2.body?.data?.balance?.amount);
check("demo wallet debited by the stake", demoBalance1 === demoBalance0 - 100, { before: demoBalance0, after: demoBalance1 });

const realMe = await http("GET", "/v1/me", { token: realToken });
const realBalance = Number(realMe.body?.data?.balance?.amount ?? 0);
check("real wallet untouched by the demo bet", realBalance === 0, realMe.body);

// --- cash out (wait for flight, then cash out the demo bet) -------------------
let cashedOut = null;
for (let i = 0; i < 30; i++) {
  const current = await http("GET", "/v1/crash/rounds/current");
  if (current.body?.data?.round?.status === "running") {
    cashedOut = await http("POST", `/v1/crash/rounds/${round.id}/cashout`, { token: demoToken, body: {} });
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
check("demo cash-out accepted", Boolean(cashedOut) && cashedOut.status === 200, cashedOut?.body);

const demoMe3 = await http("GET", "/v1/me", { token: demoToken });
const demoBalance2 = Number(demoMe3.body?.data?.balance?.amount);
check("demo win credited to the demo wallet", demoBalance2 > demoBalance1, { afterBet: demoBalance1, afterWin: demoBalance2 });

const realMe2 = await http("GET", "/v1/me", { token: realToken });
check("real wallet still untouched after the win", Number(realMe2.body?.data?.balance?.amount ?? 0) === 0, realMe2.body);

// --- operator report excludes demo wagers ------------------------------------
const report = await operatorCall("GET", "/v1/operator/players/:playerId/bets", { playerId }, { limit: "50" }, undefined);
const items = report.body?.data?.items ?? [];
check("operator bets report excludes demo wagers", report.status === 200 && items.length === 0, report.body);

const failed = results.filter((ok) => !ok).length;
console.log(`[demo] ${results.length - failed}/${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;
