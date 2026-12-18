import { CHECKED_SOURCES, readSources } from "../lib/read-sources.js";
import { MAX_MESSAGES_PER_CALL, MAX_MESSAGE_LENGTH, checkAccess, postMessages } from "../lib/discord.js";

// A small MCP server, added to Claude as a custom connector so the Civic Post Desk
// artifact can read the calendars live and post events to Discord. It is public:
// reading can only fetch the addresses in lib/sources.js, and posting needs the
// POST_KEY set in Vercel. It stores nothing.

const MAX_SOURCES_PER_CALL = 5;
const MAX_BODY = 60_000;
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const TOOLS = [
  {
    name: "list_sources",
    description: "Names of the civic calendars that read_sources can read.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "List calendars", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "read_sources",
    description:
      "Read up to 5 civic calendars live, by name. Each source returns `events` (from data feeds) or `text` (the parts of a web page near upcoming dates), for the next 6 weeks.",
    inputSchema: {
      type: "object",
      properties: { names: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_SOURCES_PER_CALL } },
      required: ["names"],
      additionalProperties: false,
    },
    annotations: { title: "Read calendars", readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "post_to_discord",
    description:
      "Post messages to the CNL Discord channel, in order, each as its own message so people can react to each. Needs the posting key. Stops at the first failure and returns one result per message attempted.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        messages: { type: "array", minItems: 1, maxItems: MAX_MESSAGES_PER_CALL, items: { type: "string", maxLength: MAX_MESSAGE_LENGTH } },
      },
      required: ["key", "messages"],
      additionalProperties: false,
    },
    annotations: { title: "Post to Discord", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];

const ACCESS_ERRORS = {
  not_set_up: "Posting isn't set up: add DISCORD_WEBHOOK_URL and POST_KEY in Vercel, then redeploy.",
  wrong_key: "That posting key doesn't match the one in Vercel.",
};

const result = (id, value) => ({ jsonrpc: "2.0", id, result: value });
const failure = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const content = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

async function callTool(id, params) {
  if (params?.name === "list_sources") {
    return result(id, content({ sources: CHECKED_SOURCES.map(({ name, group, url }) => ({ name, group, url })) }));
  }
  if (params?.name === "read_sources") {
    const names = params.arguments?.names;
    if (!Array.isArray(names) || !names.length || names.length > MAX_SOURCES_PER_CALL) {
      return failure(id, -32602, `names must list 1 to ${MAX_SOURCES_PER_CALL} sources`);
    }
    return result(id, content(await readSources(names.map(String))));
  }
  if (params?.name === "post_to_discord") {
    const { key, messages } = params.arguments || {};
    const access = checkAccess(key);
    if (access !== "ok") return result(id, { ...content({ error: access, message: ACCESS_ERRORS[access] }), isError: true });
    if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES_PER_CALL) {
      return failure(id, -32602, `messages must list 1 to ${MAX_MESSAGES_PER_CALL} messages`);
    }
    return result(id, content(await postMessages(messages)));
  }
  return failure(id, -32602, "Unknown tool");
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    const asked = params?.protocolVersion;
    return result(id, {
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "civicops", title: "CivicOps", version: "1.0.0" },
    });
  }
  if (method === "ping") return result(id, {});
  if (method === "tools/list") return result(id, { tools: TOOLS });
  if (method === "tools/call") return callTool(id, params);
  return failure(id, -32601, "Method not found");
}

export async function POST(request) {
  let message;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY) return Response.json(failure(null, -32600, "Request too large"), { status: 413 });
    message = JSON.parse(body);
  } catch {
    return Response.json(failure(null, -32700, "Parse error"), { status: 400 });
  }
  if (!message || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return Response.json(failure(null, -32600, "Invalid request"), { status: 400 });
  }
  // Notifications have no id and get no reply.
  if (message.id === undefined) return new Response(null, { status: 202 });
  return Response.json(await handle(message));
}
