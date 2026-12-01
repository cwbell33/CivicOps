import ICAL from "ical.js";

const TZ = "America/Los_Angeles";
const MAX_OCCURRENCES_PER_SERIES = 10_000;

export const pacificDate = new Intl.DateTimeFormat("en-CA", { timeZone: TZ });
const pacificTime = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

function pad(n) {
  return String(n).padStart(2, "0");
}

function cleanText(value, maxLength) {
  const text = String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function isCancelled(event) {
  return String(event.component.getFirstPropertyValue("status") || "").toUpperCase() === "CANCELLED";
}

function toRecord(event, start) {
  const base = {
    title: cleanText(event.summary, 200),
    location: cleanText(event.location, 200),
    description: cleanText(event.description, 400),
    url: String(event.component.getFirstPropertyValue("url") || ""),
  };
  if (start.isDate) {
    return { date: `${start.year}-${pad(start.month)}-${pad(start.day)}`, time: "", sortKey: Date.UTC(start.year, start.month - 1, start.day), ...base };
  }
  const instant = start.toJSDate();
  return { date: pacificDate.format(instant), time: pacificTime.format(instant), sortKey: instant.getTime(), ...base };
}

/** Upcoming events in one feed's text: Pacific dates from today through `days` ahead. */
export function readIcs(text, days) {
  const now = new Date();
  const todayPacific = pacificDate.format(now);
  // A day of slack on each side; exact filtering happens on the Pacific date.
  const windowStart = ICAL.Time.fromJSDate(new Date(now.getTime() - 86_400_000), true);
  const windowEnd = ICAL.Time.fromJSDate(new Date(now.getTime() + days * 86_400_000), true);
  const root = new ICAL.Component(ICAL.parse(text));

  // Without its VTIMEZONE registered, a TZID time is misread as floating.
  for (const tz of root.getAllSubcomponents("vtimezone")) ICAL.TimezoneService.register(tz);

  const masters = new Map();
  const exceptions = [];
  for (const component of root.getAllSubcomponents("vevent")) {
    const event = new ICAL.Event(component);
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  const orphans = [];
  for (const exception of exceptions) {
    const master = masters.get(exception.uid);
    if (master) master.relateException(exception);
    else orphans.push(exception);
  }

  const records = [];
  const consider = (event, start) => {
    if (isCancelled(event)) return;
    const record = toRecord(event, start);
    if (record.date >= todayPacific && start.compare(windowEnd) <= 0) records.push(record);
  };

  for (const event of [...masters.values(), ...orphans]) {
    if (isCancelled(event) && !event.isRecurring()) continue;
    if (!event.isRecurring()) {
      consider(event, event.startDate);
      continue;
    }
    const occurrences = event.iterator();
    let next;
    let count = 0;
    while ((next = occurrences.next()) && count++ < MAX_OCCURRENCES_PER_SERIES) {
      if (next.compare(windowEnd) > 0) break;
      if (next.compare(windowStart) < 0) continue;
      const details = event.getOccurrenceDetails(next);
      consider(details.item, details.startDate);
    }
  }
  return records;
}
