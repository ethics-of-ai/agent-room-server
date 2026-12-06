import type { ServiceConfig } from "../../domain/models";
import { withTimeout } from "../shared/asyncUtils";
import { arrayValue, objectValue, stringValue } from "../shared/jsonValues";
import { JsonRpcMethodNotFoundError } from "../shared/JsonRpcLineClient";
import {
  MAX_MCP_DELIVERY_NOTE_CHARS,
  parseMcpToolEntry,
  sanitizeMcpText,
  type RunnerMcpServerEntry,
  type RunnerMcpServersReport,
  type RunnerMcpToolEntry
} from "../shared/mcpDiscovery";
import { appendStderrTail, withCodexProbeClient } from "./childProcess";
import type { CodexRequestClient } from "./login";
import { codexUsesJsonRpc } from "./settings";

const INITIALIZE_TIMEOUT_MS = 5_000;
const MCP_LIST_TOTAL_TIMEOUT_MS = 10_000;
const MAX_CODEX_MCP_PAGES = 10;
const CODEX_MCP_PAGE_LIMIT = 50;
const MCP_LIST_METHOD = "mcpServerStatus/list";

/**
 * Spawns one isolated Codex app-server child in the backend's cwd (never a
 * registered workspace, never calling `thread/start`) and reads user-configured
 * and hosted MCP servers through `mcpServerStatus/list`.
 */
export async function discoverCodexMcpServers(
  config: ServiceConfig,
  timeoutMs = MCP_LIST_TOTAL_TIMEOUT_MS
): Promise<RunnerMcpServersReport> {
  if (!codexUsesJsonRpc(config)) {
    return {
      inspection: "unsupported",
      message: "Codex MCP inspection requires JSON-RPC protocol mode.",
      servers: []
    };
  }
  if (!config.codexExecutable) {
    return {
      inspection: "unavailable",
      message: "Codex runner requires CODEX_EXECUTABLE.",
      servers: []
    };
  }

  return withCodexProbeClient(
    config,
    {
      initializeTimeoutMs: INITIALIZE_TIMEOUT_MS,
      initializeTimeoutMessage: "Timed out initializing Codex app-server for MCP inspection"
    },
    (client) => fetchCodexMcpServers(client, timeoutMs),
    (error, stderrTail) => codexMcpErrorReport(error, stderrTail)
  );
}

/**
 * Reads paginated `mcpServerStatus/list` responses from an initialized Codex
 * JSON-RPC client within a bounded page count and wall-clock budget.
 */
export async function readCodexMcpServers(
  client: CodexRequestClient,
  timeoutMs = MCP_LIST_TOTAL_TIMEOUT_MS
): Promise<RunnerMcpServersReport> {
  try {
    return await fetchCodexMcpServers(client, timeoutMs);
  } catch (error) {
    return codexMcpErrorReport(error);
  }
}

async function fetchCodexMcpServers(
  client: CodexRequestClient,
  timeoutMs: number
): Promise<RunnerMcpServersReport> {
  const deadlineMs = Date.now() + timeoutMs;
  const seenCursors = new Set<string>();
  const servers: RunnerMcpServerEntry[] = [];
  let cursor: string | undefined;
  let truncated = false;

  for (let page = 0; page < MAX_CODEX_MCP_PAGES; page += 1) {
    const remainingMs = Math.max(1, deadlineMs - Date.now());
    const params: Record<string, unknown> = {
      detail: "toolsAndAuthOnly",
      limit: CODEX_MCP_PAGE_LIMIT,
      ...(cursor ? { cursor } : {})
    };
    const response = await withTimeout(
      client.request(MCP_LIST_METHOD, params),
      remainingMs,
      "Timed out reading MCP servers from Codex app-server."
    );
    const object = objectValue(response);
    const rawItems = Array.isArray(object?.data) ? object.data : arrayValue(object?.servers);
    for (const item of rawItems) {
      const parsed = parseCodexMcpServer(item);
      if (parsed) servers.push(parsed);
    }

    const nextCursor = stringValue(object?.nextCursor) ?? stringValue(object?.next_cursor);
    if (!nextCursor || seenCursors.has(nextCursor)) {
      cursor = undefined;
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
    if (page === MAX_CODEX_MCP_PAGES - 1) {
      truncated = true;
    }
  }

  return {
    inspection: "available",
    inspectedAt: new Date().toISOString(),
    servers,
    ...(truncated ? { truncated: true } : {})
  };
}

function codexMcpErrorReport(error: unknown, stderrTail?: string): RunnerMcpServersReport {
  if (error instanceof JsonRpcMethodNotFoundError && error.method === MCP_LIST_METHOD) {
    return {
      inspection: "unsupported",
      message: "This Codex CLI version does not support mcpServerStatus/list.",
      servers: []
    };
  }
  const rawMessage = appendStderrTail(error instanceof Error ? error.message : String(error), stderrTail);
  return {
    inspection: "unavailable",
    message:
      sanitizeMcpText(rawMessage, MAX_MCP_DELIVERY_NOTE_CHARS) ??
      "Failed to read MCP servers from Codex app-server.",
    inspectedAt: new Date().toISOString(),
    servers: []
  };
}

function parseCodexMcpServer(item: unknown): RunnerMcpServerEntry | undefined {
  const entry = objectValue(item);
  if (!entry) return undefined;
  const name = stringValue(entry.name);
  if (!name) return undefined;

  const tools = parseCodexMcpTools(entry.tools);
  const origin = stringValue(entry.source) ?? stringValue(entry.scope);
  const status = resolveCodexServerStatus(entry, tools.length);
  const serverVersion = stringValue(objectValue(entry.serverInfo)?.version) ?? stringValue(entry.version);
  const error = stringValue(entry.error);

  return {
    name,
    ...(origin ? { origin } : {}),
    ...(status ? { status } : {}),
    ...(serverVersion ? { serverVersion } : {}),
    ...(error ? { error } : {}),
    tools
  };
}

function resolveCodexServerStatus(entry: Record<string, unknown>, toolCount: number): string | undefined {
  const explicitStatus = stringValue(entry.status);
  if (explicitStatus) return explicitStatus;

  const authStatus = stringValue(entry.authStatus) ?? stringValue(entry.auth_status);
  if (!authStatus) return undefined;

  const normalized = authStatus.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  switch (normalized) {
    case "notloggedin":
    case "needsauth":
    case "unauthenticated":
    case "authrequired":
      return "needs_auth";
    case "oauth":
    case "bearertoken":
    case "authenticated":
      return "connected";
    case "unsupported":
      // Codex uses `authStatus: "unsupported"` for servers that do not use OAuth
      // (such as local stdio servers). Avoid fabricating "connected" when no tools
      // were reported, and avoid surfacing "unsupported" as a broken status.
      return toolCount > 0 ? "connected" : undefined;
    default:
      return authStatus;
  }
}

function parseCodexMcpTools(rawTools: unknown): RunnerMcpToolEntry[] {
  const tools: RunnerMcpToolEntry[] = [];
  if (Array.isArray(rawTools)) {
    for (const item of rawTools) {
      const tool = objectValue(item);
      const parsed = parseMcpToolEntry(stringValue(tool?.name), tool);
      if (parsed) tools.push(parsed);
    }
    return tools;
  }

  const record = objectValue(rawTools);
  if (!record) return tools;
  for (const [key, value] of Object.entries(record)) {
    const tool = objectValue(value);
    const name = stringValue(tool?.name) ?? stringValue(key);
    const parsed = parseMcpToolEntry(name, tool);
    if (parsed) tools.push(parsed);
  }
  return tools;
}
