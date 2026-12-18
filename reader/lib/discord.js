import { createHash, timingSafeEqual } from "node:crypto";

// Posts messages to one Discord channel through a webhook, in order, one Discord
// message each. The Civic Post Desk writes the messages, one per event, so people
// can react to each. Both settings live only in Vercel's environment variables:
// DISCORD_WEBHOOK_URL (anyone holding it can post to the channel) and POST_KEY
// (the Civic Post Desk sends it with every request).

export const MAX_MESSAGES_PER_CALL = 26;
export const MAX_MESSAGE_LENGTH = 2000;
const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const GAP_MS = 700; // Discord allows about 5 webhook messages per 2 seconds.

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sameKey(given, expected) {
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(String(expected)).digest();
  return timingSafeEqual(a, b);
}

/** Whether posting is set up, and whether this key may use it. Never reveals either value. */
export function checkAccess(key) {
  const webhook = process.env.DISCORD_WEBHOOK_URL || "";
  const expected = process.env.POST_KEY || "";
  if (!WEBHOOK.test(webhook) || expected.length < 24) return "not_set_up";
  if (typeof key !== "string" || !key || !sameKey(key, expected)) return "wrong_key";
  return "ok";
}

async function send(content) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${process.env.DISCORD_WEBHOOK_URL}?wait=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Never ping anyone, even if a message says @everyone.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true, id: String((await res.json()).id || "") };
    if (res.status !== 429 || attempt) return { ok: false, error: `Discord said ${res.status}` };
    const body = await res.json().catch(() => ({}));
    await wait(Math.min(10, Number(body.retry_after) || 2) * 1000);
  }
  return { ok: false, error: "Discord was busy" };
}

/** Posts each message in order. Stops at the first failure, so the channel never gets them out of order. */
export async function postMessages(messages) {
  const results = [];
  for (const [i, raw] of messages.entries()) {
    const content = typeof raw === "string" ? raw.trim() : "";
    if (!content || content.length > MAX_MESSAGE_LENGTH) {
      results.push({ ok: false, error: content ? `Over ${MAX_MESSAGE_LENGTH} characters` : "Empty message" });
      break;
    }
    if (i) await wait(GAP_MS);
    const sent = await send(content);
    results.push(sent);
    if (!sent.ok) break;
  }
  return { results };
}
