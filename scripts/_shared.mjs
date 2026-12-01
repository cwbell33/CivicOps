import { readFileSync } from "node:fs";

export const EVENTS_PATHNAME = "cnl-events.json";
export const STATUS_PATHNAME = "refresh-status.json";

export function die(message, exitCode = 1) {
  console.error(`\n✖ ${message}\n`);
  process.exit(exitCode);
}

/**
 * Reads a setting from the environment, falling back to the project's
 * .env.local. Resolved relative to this file, not the working directory, so
 * the scripts work when launched from anywhere.
 */
export function readSetting(name) {
  if (process.env[name]) return process.env[name];
  try {
    const raw = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
    const match = raw.match(new RegExp(`^[ \t]*${name}[ \t]*=[ \t]*(.*?)[ \t]*$`, "m"));
    return match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
  } catch {
    return ""; // No .env.local.
  }
}

export function loadToken() {
  const token = readSetting("BLOB_READ_WRITE_TOKEN");
  if (!token) {
    die(
      "No BLOB_READ_WRITE_TOKEN found.\n" +
        "  Add it to .env.local:  BLOB_READ_WRITE_TOKEN=vercel_blob_rw_...\n" +
        "  Get it from the Vercel dashboard under Storage > your Blob store."
    );
  }
  return token;
}
