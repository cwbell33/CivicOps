#!/usr/bin/env node
/**
 * Print upcoming events from one or more public iCalendar (.ics) feeds.
 *
 * Usage:  node scripts/read-calendar.mjs <ics-url> [more-ics-urls...] [--days=42]
 *
 * Prints JSON: { "events": [...], "errors": [...] }. Events are sorted by start
 * time, with dates and times in Pacific time; time is "" for all-day events.
 *
 * Repeating events are expanded, rescheduled occurrences use their new date,
 * and cancelled occurrences are skipped. Read the raw feed with this rather
 * than Google Calendar's embedded agenda view: that view files evening events
 * under the next day for some calendars.
 */

import { readIcs } from "../reader/lib/ics.js";

async function main() {
  const args = process.argv.slice(2);
  const daysArg = args.find((a) => a.startsWith("--days="));
  const days = daysArg ? Number(daysArg.slice("--days=".length)) : 42;
  const urls = args.filter((a) => !a.startsWith("--"));

  if (!urls.length || !Number.isFinite(days) || days <= 0) {
    console.error("Usage: node scripts/read-calendar.mjs <ics-url> [more-ics-urls...] [--days=42]");
    process.exit(1);
  }

  const events = [];
  const errors = [];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      events.push(...readIcs(await res.text(), days));
    } catch (err) {
      errors.push({ url, error: err.message });
    }
  }

  const seen = new Set();
  const unique = events
    .sort((a, b) => a.sortKey - b.sortKey)
    .filter((e) => {
      const key = `${e.title.toLowerCase()}|${e.date}|${e.time}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(({ sortKey, ...rest }) => rest);

  console.log(JSON.stringify({ events: unique, errors }, null, 2));
  if (!unique.length && errors.length === urls.length) process.exit(1);
}

main().catch((err) => {
  console.error(`✖ ${err.message}`);
  process.exit(1);
});
