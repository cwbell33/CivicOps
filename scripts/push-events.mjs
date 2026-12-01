#!/usr/bin/env node
/**
 * Push a list of events into the app's shared storage.
 *
 * Usage:  node scripts/push-events.mjs <path-to-json-file>
 *
 * The JSON file may be either a bare array of events, or an object shaped
 * like { "events": [ ... ] }. Each event should look like:
 *
 *   {
 *     "title": "Seattle City Council — Land Use Committee",
 *     "date": "2026-09-24",
 *     "time": "9:30 AM",
 *     "location": "City Hall, 600 4th Ave",
 *     "category": "Political",
 *     "issue": "Housing",
 *     "why": "Comprehensive plan upzone discussion",
 *     "source": "Seattle City Council",
 *     "url": "https://..."
 *   }
 *
 * category is one of: Volunteering | Political | Community Outreach
 * issue is one of:    Housing | Transit | General
 *
 * New events are merged into whatever is already stored; anything matching an
 * existing title + date is skipped, so running this twice is harmless.
 *
 * Every run also clears out events whose date has passed, so the stored list
 * only ever holds what is still upcoming. Today counts as upcoming: a meeting
 * this morning stays listed until tomorrow. An event with no date, or a date
 * that isn't YYYY-MM-DD, can't be placed in time and is left out.
 *
 * Every successful run, including one that adds nothing new, records its time
 * in storage. scripts/refresh-status.mjs reads that record.
 */

import { readFileSync } from "node:fs";
import { get, put } from "@vercel/blob";
import { EVENTS_PATHNAME, STATUS_PATHNAME, die, loadToken } from "./_shared.mjs";

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
// Events are Seattle-local, so "past" is judged in Pacific time wherever this
// runs. en-CA formats as YYYY-MM-DD, which compares correctly as a string.
const pacificDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" });

function isUpcoming(event, today) {
  const date = event?.date || "";
  return DATE_SHAPE.test(date) && date >= today;
}

function eventKey(event) {
  return `${(event.title || "").toLowerCase().trim()}|${event.date || ""}`;
}

function byDate(a, b) {
  return (a.date || "9999").localeCompare(b.date || "9999");
}

async function readExisting(token) {
  const result = await get(EVENTS_PATHNAME, { access: "private", useCache: false, token });
  // A store with nothing written yet is expected, not an error.
  if (!result || result.statusCode !== 200 || !result.stream) return [];
  const parsed = JSON.parse(await new Response(result.stream).text());
  return Array.isArray(parsed) ? parsed : [];
}

async function writeJson(pathname, value, token) {
  await put(pathname, JSON.stringify(value), {
    access: "private",
    contentType: "application/json",
    allowOverwrite: true,
    token,
  });
}

async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    die("No file given.\n  Usage: node scripts/push-events.mjs <path-to-json-file>");
  }

  const token = loadToken();

  let fileContents;
  try {
    fileContents = readFileSync(inputPath, "utf8");
  } catch {
    die(`Couldn't read "${inputPath}". Check the path and try again.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(fileContents);
  } catch (err) {
    die(`"${inputPath}" isn't valid JSON.\n  ${err.message}`);
  }

  const incoming = Array.isArray(parsed) ? parsed : parsed?.events;
  if (!Array.isArray(incoming)) {
    die(`Expected a JSON array of events, or an object with an "events" array.`);
  }

  const today = pacificDate.format(new Date());
  const titled = incoming.filter((e) => e && typeof e.title === "string" && e.title.trim());
  const valid = titled.filter((e) => isUpcoming(e, today));
  const noTitle = incoming.length - titled.length;
  const notUpcoming = titled.length - valid.length;
  if (!valid.length) die("No usable events in that file (none had both a title and an upcoming date).");

  console.log(`Read ${valid.length} upcoming event(s) from ${inputPath}.`);
  if (noTitle) console.log(`  (skipped ${noTitle} entry/entries with no title)`);
  if (notUpcoming) console.log(`  (skipped ${notUpcoming} entry/entries dated before ${today}, or with no usable date)`);

  let existing;
  try {
    existing = await readExisting(token);
  } catch (err) {
    die(`Couldn't read current events from storage.\n  ${err.message}`);
  }
  console.log(`Storage currently holds ${existing.length} event(s).`);

  const kept = existing.filter((e) => isUpcoming(e, today));
  const expired = existing.length - kept.length;
  if (expired) console.log(`Clearing ${expired} event(s) whose date has passed.`);

  const keptKeys = new Set(kept.map(eventKey));
  const fresh = valid.filter((e) => !keptKeys.has(eventKey(e)));
  const merged = fresh.length ? [...kept, ...fresh].sort(byDate) : kept;

  try {
    if (fresh.length || expired) await writeJson(EVENTS_PATHNAME, merged, token);
    await writeJson(
      STATUS_PATHNAME,
      { lastSuccessAt: new Date().toISOString(), added: fresh.length, total: merged.length },
      token
    );
  } catch (err) {
    die(`Write to storage failed.\n  ${err.message}`);
  }

  if (!fresh.length) {
    const cleared = expired ? ` Cleared ${expired} past event(s); ${merged.length} still upcoming.` : "";
    console.log(`\n✓ Nothing new — every event was already stored.${cleared} Refresh recorded.\n`);
    return;
  }
  console.log(
    `\n✓ Added ${fresh.length} new event(s)${expired ? `, cleared ${expired} past one(s)` : ""}.` +
      ` Storage now holds ${merged.length}.\n  Reload the live site to see them.\n`
  );
}

main().catch((err) => die(err.message));
