import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

const baseUrl = (process.env.GATEWAY_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const results = [];

// Mirrors services/crash `sha256-hmac-roundid-v1` so the smoke run can prove
// the gateway exposes a recomputable fairness contract, not just a 200 response.
function expectedCrashPoint(serverSeed, roundId, houseEdge = 0.02, maxMultiplier = 100) {
  const digest = createHmac("sha256", serverSeed).update(roundId).digest();
  const unit = digest.readUInt32BE(0) / 0x100000000;
  if (unit < houseEdge) return 1;
  const normalised = (unit - houseEdge) / (1 - houseEdge);
  const raw = Math.min(maxMultiplier, 1 / (1 - normalised * 0.99));
  return Math.max(1, Math.floor(raw * 100) / 100);
}

async function request(label, path, options = {}) {
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: { "content-type": "application/json", ...(options.headers ?? {}) },
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    let body;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    results.push({ label, ok: res.ok, status: res.status, body });
    return body;
  } catch (err) {
    results.push({ label, ok: false, status: 0, body: { message: err.message } });
    return null;
  }
}

await request("gateway liveness", "/health");
await request("all downstream services ready", "/ready");
// The unified crash game must be behind the gateway, not just running in a
// container: this probes the player-facing route before any account exists.
await request("crash round feed", "/v1/crash/rounds/current");
// The Aviator design documents require a public way to recompute a round.
const fairnessServerSeed = randomBytes(32).toString("hex");
const fairnessRoundId = randomUUID();
const fairnessPoint = expectedCrashPoint(fairnessServerSeed, fairnessRoundId);
const fairness = await request("crash fairness verify", "/v1/fairness/verify", {
  method: "POST",
  body: JSON.stringify({
    serverSeed: fairnessServerSeed,
    roundId: fairnessRoundId,
    seedHash: createHash("sha256").update(fairnessServerSeed).digest("hex"),
    crashPoint: fairnessPoint,
  }),
});
results.push({
  label: "crash fairness proof",
  ok: fairness?.data?.valid === true
    && fairness.data.algorithm === "sha256-hmac-roundid-v1"
    && Math.abs(Number(fairness.data.crashPoint) - fairnessPoint) < 0.001,
  status: 200,
  body: fairness?.data ?? { message: "no fairness response" },
});
// Edge abuse controls must be active even before a player logs in.
try {
  const limited = await fetch(`${baseUrl}/v1/crash/rounds/current`, {
    signal: AbortSignal.timeout(5000),
  });
  const rateHeader = limited.headers.get("x-ratelimit-limit");
  results.push({
    label: "rate limit headers",
    ok: Boolean(rateHeader),
    status: limited.status,
    body: rateHeader ? {} : { message: "missing X-RateLimit-Limit on player route" },
  });
} catch (err) {
  results.push({ label: "rate limit headers", ok: false, status: 0, body: { message: err.message } });
}

const suffix = randomBytes(6).toString("hex");
const username = `smoke_${suffix}`;
const email = `${username}@example.invalid`;
const password = `Smoke-${suffix}-${randomBytes(8).toString("hex")}`;

await request("auth register", "/v1/auth/register", {
  method: "POST",
  body: JSON.stringify({ username, email, password }),
});
const loggedIn = await request("auth login", "/v1/auth/login", {
  method: "POST",
  body: JSON.stringify({ identifier: username, password }),
});
const token = loggedIn?.data?.token;

if (token) {
  await request("auth me", "/v1/auth/me", {
    headers: { authorization: `Bearer ${token}` },
  });
  // Paper-only strategy lab: proves the vendored bot strategies were unified
  // into the platform without touching a real wallet or external betting site.
  await request("crash strategy lab", "/v1/crash/strategy-lab/run", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ seed: "smoke", rounds: 50, stake: 10, target: 2, strategies: ["flat"] }),
  });
} else {
  results.push({ label: "auth me", ok: false, status: 0, body: { message: "no token from login" } });
}

for (const result of results) {
  const line = result.ok ? "PASS" : "FAIL";
  console.log(`[smoke] ${line} ${result.label} (${result.status})`);
  if (!result.ok) console.error(`        ${JSON.stringify(result.body)}`);
}

const failed = results.filter((result) => !result.ok).length;
console.log(`[smoke] ${results.length - failed}/${results.length} checks passed`);
if (failed) process.exitCode = 1;
