#!/usr/bin/env node
/**
 * Post the top upcoming events to a Discord channel.
 *
 * Usage:  node scripts/post-to-discord.mjs [--count=5] [--days=7] [--send]
 *
 * Without --send this only prints a preview; nothing is posted. Posting needs
 * DISCORD_WEBHOOK_URL in .env.local. Anyone holding that URL can post to the
 * channel, so treat it like a password.
 *
 * "Top" means housing and transit events first, then the soonest. The chosen
 * events are then listed in date order. Events are read from the public site.
 */

import { die, readSetting } from "./_shared.mjs";

const SITE = "https://civic-ops-toon.vercel.app";
const TZ = "America/Los_Angeles";
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const COLORS = { Housing: 0xd97706, Transit: 0x0284c7, General: 0x64748b };

const pacificDate = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const pacificClock = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

function numberArg(name, fallback, max) {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!arg) return fallback;
  const value = Number(arg.split("=")[1]);
  if (!Number.isInteger(value) || value < 1 || value > max) die(`--${name} must be a whole number from 1 to ${max}.`);
  return value;
}

/** "5:45 PM" -> "17:45"; null when there is no readable start time. */
function clock24(time) {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/i.exec((time || "").trim());
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${m[2] || "00"}`;
}

/** Event text comes from outside sites, so keep it from acting as Discord formatting. */
function plain(value, maxLength) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const short = text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
  return short.replace(/[\\*_~`|<>[\]()#@]/g, "\\$&");
}

function pickTop(events, { now, count, days }) {
  const today = pacificDate.format(now);
  const nowClock = pacificClock.format(now);
  const [y, m, d] = today.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1, d + days - 1)).toISOString().slice(0, 10);
  const startsAt = (e) => `${e.date} ${clock24(e.time) || "00:00"}`;

  const seen = new Set();
  const upcoming = events
    .filter((e) => e?.title && DATE_SHAPE.test(e.date || "") && e.date >= today && e.date <= last)
    .filter((e) => e.date > today || (clock24(e.time) || "24:00") > nowClock)
    .filter((e) => {
      // One event can be stored twice under slightly different titles.
      if (!e.time || !e.location) return true;
      const key = [e.date, e.time, e.location, e.source].join("|").toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const isCore = (e) => e.issue === "Housing" || e.issue === "Transit";
  return upcoming
    .sort((a, b) => isCore(b) - isCore(a) || startsAt(a).localeCompare(startsAt(b)))
    .slice(0, count)
    .sort((a, b) => startsAt(a).localeCompare(startsAt(b)));
}

function toEmbed(event) {
  const day = dayLabel.format(new Date(`${event.date}T00:00:00Z`));
  const lines = [`**${day}${event.time ? ` · ${plain(event.time, 40)}` : ""}**`];
  if (event.location) lines.push(`📍 ${plain(event.location, 200)}`);
  if (event.why) lines.push(plain(event.why, 300));
  const embed = {
    title: plain(event.title, 120),
    description: lines.join("\n"),
    color: COLORS[event.issue] ?? COLORS.General,
    footer: { text: [event.issue, event.source].filter(Boolean).join(" · ").slice(0, 200) },
  };
  if (/^https?:\/\//i.test(event.url || "")) embed.url = event.url;
  return embed;
}

async function main() {
  const count = numberArg("count", 5, 10); // Discord allows 10 embeds per message.
  const days = numberArg("days", 7, 42);

  const send = process.argv.includes("--send");
  const webhook = readSetting("DISCORD_WEBHOOK_URL");
  if (send && !webhook) die("No DISCORD_WEBHOOK_URL found. Add it to .env.local.");
  if (send && !/^https:\/\/(?:\w+\.)?discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
    die("DISCORD_WEBHOOK_URL isn't a Discord webhook address.");
  }

  const res = await fetch(`${SITE}/api/events`);
  if (!res.ok) throw new Error(`Couldn't read events from the site (HTTP ${res.status}).`);
  const { events } = await res.json();
  const top = pickTop(Array.isArray(events) ? events : [], { now: new Date(), count, days });
  if (!top.length) {
    console.log(`No events in the next ${days} day(s). Nothing to post.`);
    return;
  }

  const payload = {
    content: `**Top civic events, next ${days} days** · [See all](<${SITE}>)`,
    embeds: top.map(toEmbed),
    allowed_mentions: { parse: [] }, // Never ping @everyone or anyone else.
  };

  if (!send) {
    console.log(`PREVIEW (nothing posted)\n\n${payload.content}\n`);
    for (const e of payload.embeds) console.log(`${e.title}\n${e.description}\n${e.footer.text}\n${e.url || "(no link)"}\n`);
    return;
  }

  const post = await fetch(`${webhook}?wait=true`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!post.ok) throw new Error(`Discord refused the post (HTTP ${post.status}).`);
  console.log(`✓ Posted ${top.length} event(s) to Discord.`);
}

// The webhook URL is a secret, so report only the error's message. Sets the exit
// code instead of calling die(): exiting right after a fetch crashes on Windows.
main().catch((err) => {
  console.error(`\n✖ ${err.message}\n`);
  process.exitCode = 1;
});
