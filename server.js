import http from "node:http";

const HEALTH_URL = process.env.HEALTH_URL;
const PORT = Number(process.env.PORT) || 3000;
const INTERVAL_MS = Math.max(30, Number(process.env.CHECK_INTERVAL_SECONDS) || 300) * 1000;
const FAILS_BEFORE_ALERT = 2; // avoids alerts for a single blip
const WEBHOOK = process.env.DISCORD_WEBHOOK_URL || ""; // optional

if (!HEALTH_URL) { console.error("HEALTH_URL is not set."); process.exit(1); }

let presence = null; // set when the optional online-status connection is enabled
const state = { ok: null, status: null, responseMs: null, lastCheck: null, failures: 0, downSince: null, error: null };

async function notify(text) {
  if (!WEBHOOK) return;
  try {
    await fetch(WEBHOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(8000) });
  } catch (e) { console.error("[alert] could not send:", e.message); }
}

async function check() {
  const started = Date.now();
  let ok = false, status = null, error = null;
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(10000), headers: { "user-agent": "RoVerify-Monitor/1.0" } });
    status = res.status;
    const body = await res.json().catch(() => null);
    ok = res.ok && body?.ok === true;
    if (!ok) error = `Unexpected response (HTTP ${status})`;
  } catch (e) { error = e?.name === "TimeoutError" ? "Timed out after 10s" : "Could not connect"; }

  const wasDown = state.failures >= FAILS_BEFORE_ALERT;
  Object.assign(state, { ok, status, error, responseMs: Date.now() - started, lastCheck: new Date().toISOString() });
  if (ok) {
    if (wasDown) { console.log("[monitor] recovered"); await notify("✅ RoVerify is back online."); }
    state.failures = 0; state.downSince = null;
    console.log(`[monitor] up (${state.responseMs} ms)`);
  } else {
    state.failures++;
    if (!state.downSince) state.downSince = state.lastCheck;
    console.error(`[monitor] DOWN: ${error}`);
    if (state.failures === FAILS_BEFORE_ALERT) await notify(`🚨 RoVerify health check is failing: ${error}.`);
  }
}

http.createServer((req, res) => {
  if (req.method !== "GET" || !["/", "/health"].includes(req.url.split("?")[0])) { res.writeHead(404); return res.end("Not Found"); }
  const { ok, status, responseMs, lastCheck, failures, downSince, error } = state;
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ service: "roverify-monitor", roverifyUp: ok, httpStatus: status, responseMs, lastCheck, consecutiveFailures: failures, downSince, error, botShowsOnline: presence ? presence.isReady() : null }));
}).listen(PORT, () => console.log(`[monitor] listening on ${PORT}, checking every ${INTERVAL_MS / 1000}s`));

check();
setInterval(check, INTERVAL_MS);

// Optional: keeps the bot showing as online in Discord. Presence only: no commands or interactions are
// handled here (those stay on the Cloudflare Worker via the Interactions Endpoint URL).
if (process.env.DISCORD_BOT_TOKEN) {
  const { Client, ActivityType } = await import("discord.js");
  presence = new Client({ intents: [], presence: { status: "online", activities: [{ name: process.env.BOT_STATUS_TEXT || "Verify. Connect. Synchronize.", type: ActivityType.Playing }] } });
  presence.once("clientReady", c => console.log(`[presence] online as ${c.user.tag}`));
  presence.on("error", e => console.error("[presence]", e.message));
  presence.login(process.env.DISCORD_BOT_TOKEN).catch(e => console.error("[presence] login failed:", e.message));
}
