import { DEFAULT_SOURCES } from "./sources.js";
import { pacificDate, readIcs } from "./ics.js";

// Reads the source calendars live, for the connector in api/mcp.js. Feeds come
// back as ready-made events. Web pages come back as text, cut down to the parts
// near an upcoming date, for Claude to pick events out of.

export const WINDOW_DAYS = 42;
// Plain on purpose: Habitat's server drops requests with a browser-like agent.
const HEADERS = { "user-agent": "CivicOps/1.0" };
const TIMEOUT_MS = 20_000;
const MAX_PAGE_TEXT = 12_000;
const CONTEXT = 500;
const CACHE_MS = 5 * 60_000;
const cache = new Map();

export const CHECKED_SOURCES = DEFAULT_SOURCES.filter((s) => s.checkUrl);

async function get(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const entry = { at: Date.now(), type: res.headers.get("content-type") || "", text: await res.text() };
  cache.set(url, entry);
  return entry;
}

function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function oneLine(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function clock12(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const CANCELLED = /cancel/i;
const NOT_A_PAGE = /zoom\.|meet\.google|teams\.|webex|goto|basecamp/i;

/** The first public page linked in an event's description; never a video-call link. */
function linkIn(text) {
  return (text.match(/https:\/\/[^ <>"')]+/g) || []).find((u) => !NOT_A_PAGE.test(u)) || "";
}

/** Matches one meeting across calendars that word its name differently. */
function meetingKey(date, title) {
  return `${date}|${String(title).toLowerCase().replace(/&/g, "and").replace(/^[a-z ]+: /, "").replace(/[^a-z]+/g, " ").trim()}`;
}

/** One entry per meeting, keeping the agenda and the more specific link. */
function combine(events, cancelled) {
  const byKey = new Map();
  for (const e of events) {
    const key = meetingKey(e.date, e.title);
    if (cancelled.has(key)) continue;
    const first = byKey.get(`${key}|${e.time}`);
    if (!first) byKey.set(`${key}|${e.time}`, { ...e });
    else if (e.agenda) Object.assign(first, { details: e.details, url: e.url, agenda: true });
  }
  return [...byKey.values()].map(({ agenda, ...e }) => e);
}

/** Agenda item titles, so a full council meeting can be judged on its topics. */
async function legistarAgenda(client, id) {
  try {
    const items = JSON.parse((await get(`https://webapi.legistar.com/v1/${client}/events/${id}/eventitems`)).text);
    return oneLine(items.map((i) => oneLine(i.EventItemTitle, 180)).filter((t) => t.length > 25).join("; "), 1500);
  } catch {
    return "";
  }
}

async function readLegistar(url, json, today, until, cancelled) {
  const client = /\/v1\/([^/]+)\//.exec(url)[1];
  for (const e of json) {
    if (CANCELLED.test(`${e.EventAgendaStatusName} ${e.EventComment || ""}`)) cancelled.add(meetingKey(String(e.EventDate).slice(0, 10), e.EventBodyName));
  }
  const meetings = json.filter((e) => {
    const date = String(e.EventDate).slice(0, 10);
    return date >= today && date <= until && !CANCELLED.test(`${e.EventAgendaStatusName} ${e.EventComment || ""}`);
  });
  return Promise.all(meetings.map(async (e) => ({
    title: oneLine(e.EventBodyName, 200),
    date: String(e.EventDate).slice(0, 10),
    time: oneLine(e.EventTime, 20),
    location: oneLine(e.EventLocation, 200),
    url: e.EventInSiteURL || "",
    details: e.EventAgendaFile ? await legistarAgenda(client, e.EventId) : "",
    agenda: Boolean(e.EventAgendaFile),
  })));
}

/** CivicClerk marks times as UTC, but they are already local. */
function readCivicClerk(json, source, today, until) {
  return (json.value || [])
    .map((e) => ({
      title: oneLine(e.eventName, 200),
      date: String(e.startDateTime).slice(0, 10),
      time: clock12(String(e.startDateTime).slice(11, 16)),
      location: oneLine(e.eventLocation?.address1, 200),
      url: source.url,
      details: "",
    }))
    .filter((e) => e.date >= today && e.date <= until && !CANCELLED.test(e.title));
}

function decode(text) {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&(?:rsquo|lsquo|apos);/g, "'")
    .replace(/&(?:ndash|mdash);/g, "-").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&[a-z]+;/gi, " ");
}

/** Page text with each link's address beside it, so events keep their own links. */
function pageText(html, base) {
  const withLinks = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const words = label.replace(/<[^>]+>/g, " ").trim();
      try {
        const link = new URL(decode(href), base);
        link.hash = "";
        if (words && /^https?:$/.test(link.protocol)) return ` ${words} (${link.href}) `;
      } catch {
        // Not a usable address; keep the words.
      }
      return ` ${words} `;
    });
  return decode(withLinks.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Only the parts of a page near a date inside the window. */
function nearUpcomingDates(text, today, until) {
  const short = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const patterns = [];
  for (let d = today; d <= until; d = addDays(d, 1)) {
    const [y, m, day] = d.split("-").map(Number);
    patterns.push(`${short[m - 1]}[a-z]*\\.?,?\\s+0?${day}(?!\\d)`, `(?<!\\d)0?${day}\\s+${short[m - 1]}[a-z]*`, `(?<!\\d)0?${m}/0?${day}(?:/(?:${y}|${y % 100}))?(?![\\d/])`, d);
  }
  const re = new RegExp(patterns.join("|"), "gi");
  const spans = [];
  for (const match of text.matchAll(re)) {
    const from = Math.max(0, match.index - CONTEXT);
    const to = Math.min(text.length, match.index + CONTEXT);
    const last = spans[spans.length - 1];
    if (last && from <= last[1]) last[1] = to;
    else spans.push([from, to]);
  }
  return spans.map(([from, to]) => text.slice(from, to)).join("\n...\n").slice(0, MAX_PAGE_TEXT);
}

/** "Arts Commission" alone doesn't say whose, so put the city first. */
function withPlace(title, source) {
  const place = /^(.+?)(?: City| County)? Council$/.exec(source.name)?.[1];
  if (!place || title.toLowerCase().includes(place.toLowerCase())) return title;
  return `${source.name.replace(/ (?:City )?Council$/, "")}: ${title}`;
}

async function readSource(source, today, until) {
  const base = { name: source.name, group: source.group, url: source.url };
  const urls = [].concat(source.checkUrl).map((u) => u.replaceAll("{today}", today).replaceAll("{year}", today.slice(0, 4)));
  try {
    const events = [];
    const cancelled = new Set();
    let text = "";
    let failure = null;
    for (const url of urls) {
      let body;
      try {
        body = await get(url);
      } catch (err) {
        failure = err;
        continue;
      }
      if (/calendar/.test(body.type) || /\.ics$/.test(url)) {
        events.push(...readIcs(body.text, WINDOW_DAYS).filter((e) => !CANCELLED.test(e.title)).map((e) => ({
          title: e.title, date: e.date, time: e.time, location: e.location, url: /^https:/.test(e.url) ? e.url : linkIn(e.description) || source.url, details: e.description,
        })));
      } else if (/json/.test(body.type)) {
        const json = JSON.parse(body.text);
        events.push(...(Array.isArray(json) ? await readLegistar(url, json, today, until, cancelled) : readCivicClerk(json, source, today, until)));
      } else {
        const near = nearUpcomingDates(pageText(body.text, url), today, until);
        if (near) text += `${text ? "\n\n" : ""}Page (${url}):\n${near}`;
      }
    }
    // A source with several addresses still counts if any of them could be read.
    if (failure && !events.length && !text) throw failure;
    const titled = events.map((e) => ({ ...e, title: withPlace(e.title, source) }));
    return { ...base, ok: true, events: combine(titled, cancelled), text };
  } catch (err) {
    const error = /^HTTP \d+$/.test(err.message) ? err.message : err.name === "TimeoutError" ? "Timed out" : "Couldn't be read";
    return { ...base, ok: false, error, events: [], text: "" };
  }
}

/** Reads the named sources. Names not in lib/sources.js are ignored. */
export async function readSources(names) {
  const today = pacificDate.format(new Date());
  const until = addDays(today, WINDOW_DAYS);
  const wanted = CHECKED_SOURCES.filter((s) => names.includes(s.name));
  return { today, until, sources: await Promise.all(wanted.map((s) => readSource(s, today, until))) };
}
