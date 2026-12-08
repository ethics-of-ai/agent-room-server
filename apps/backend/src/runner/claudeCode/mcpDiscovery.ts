import type { ServiceConfig } from "../../domain/models";
import { AsyncEventQueue } from "../shared/AsyncEventQueue";
import { withTimeout } from "../shared/asyncUtils";
import { arrayValue, objectValue, stringValue } from "../shared/jsonValues";
import {
  MAX_MCP_DELIVERY_NOTE_CHARS,
  normalizeMcpOrigin,
  parseMcpToolEntry,
  sanitizeMcpText,
  type RunnerMcpServerEntry,
  type RunnerMcpServersReport,
  type RunnerMcpToolEntry
} from "../shared/mcpDiscovery";
import { claudeCodeLoginCheck } from "./discovery";
import type { ClaudeCodeQuery, ClaudeCodeQueryLoader } from "./sdk";
import { claudeCodeQueryOptions, effectiveClaudeCodeSettings } from "./settings";

const MCP_STATUS_TIMEOUT_MS = 20_000;
const ACCOUNT_INFO_TIMEOUT_MS = 5_000;
const SIGNED_OUT_CONNECTORS_MESSAGE =
  "Claude Code is not signed in. Sign in with claude auth login on your Mac to load hosted claude.ai connectors, then refresh.";
const SIGNED_OUT_SUGGESTED_COMMAND = "claude auth login";

/**
 * Spawns one isolated Claude Code SDK query in the backend's own cwd with
 * `settingSources: ["user"]` and no AgentRoom SDK MCP server attached, then
 * reads `mcpServerStatus()`. Verified against Claude Code 2.1.325: passing
 * `settingSources: []` hides user and plugin MCP servers, while `["user"]`
 * returns user, plugin, managed, and `claude.ai` hosted servers without
 * loading workspace `.mcp.json` files (`project` / `local` sources remain
 * excluded both by the SDK and defensively below).
 */
export async function discoverClaudeCodeMcpServers(
  config: ServiceConfig,
  loadQuery: ClaudeCodeQueryLoader,
  timeoutMs = MCP_STATUS_TIMEOUT_MS
): Promise<RunnerMcpServersReport> {
  let session: { query: ClaudeCodeQuery; input: AsyncEventQueue<unknown> } | undefined;
  try {
    const queryFunction = await loadQuery();
    const input = new AsyncEventQueue<unknown>();
    const baseOptions = claudeCodeQueryOptions(
      config,
      process.cwd(),
      effectiveClaudeCodeSettings(config, undefined),
      { forceIsolation: true }
    );
    const query = queryFunction({
      prompt: input,
      options: {
        ...baseOptions,
        settingSources: ["user"]
      }
    });
    session = { query, input };

    if (typeof query.mcpServerStatus !== "function") {
      return {
        inspection: "unsupported",
        message: "This Claude Code SDK version cannot report MCP server status.",
        servers: []
      };
    }

    const rawStatuses = await withTimeout(
      Promise.resolve(query.mcpServerStatus()),
      timeoutMs,
      "Timed out reading Claude Code MCP servers"
    );
    const servers = parseClaudeCodeMcpStatuses(rawStatuses);
    const hasHostedConnectors = servers.some((server) => normalizeMcpOrigin(server.origin) === "claudeai");
    // Query accountInfo after mcpServerStatus so the child's cold-start MCP init
    // has already finished and accountInfo does not race against its 5 s timeout.
    const account = hasHostedConnectors
      ? undefined
      : await readOptionalAccountInfo(query, Math.min(timeoutMs, ACCOUNT_INFO_TIMEOUT_MS));
    const signedOut = account !== undefined && claudeCodeLoginCheck(account).status === "unavailable";
    const message = signedOut ? SIGNED_OUT_CONNECTORS_MESSAGE : undefined;
    return {
      inspection: "available",
      ...(message ? { message, suggestedCommand: SIGNED_OUT_SUGGESTED_COMMAND, cacheable: false } : {}),
      inspectedAt: new Date().toISOString(),
      servers
    };
  } catch (error) {
    return {
      inspection: "unavailable",
      message:
        sanitizeMcpText(error instanceof Error ? error.message : String(error), MAX_MCP_DELIVERY_NOTE_CHARS) ??
        "Failed to read MCP servers from Claude Code.",
      inspectedAt: new Date().toISOString(),
      servers: []
    };
  } finally {
    if (session) {
      session.input.close();
      void Promise.resolve(session.query.return?.(undefined)).catch(() => undefined);
    }
  }
}

export function parseClaudeCodeMcpStatuses(rawStatuses: unknown): RunnerMcpServerEntry[] {
  const servers: RunnerMcpServerEntry[] = [];
  for (const item of arrayValue(rawStatuses)) {
    const entry = objectValue(item);
    if (!entry) continue;
    const source = stringValue(entry.source)?.trim().toLowerCase();
    const scope = stringValue(entry.scope)?.trim().toLowerCase();
    // Exclude AgentRoom's own in-process SDK server and any project/local workspace servers.
    if (source === "sdk" || source === "project" || source === "local" || scope === "project" || scope === "local") {
      continue;
    }
    const name = stringValue(entry.name);
    if (!name) continue;

    const status = stringValue(entry.status);
    const origin = stringValue(entry.source) ?? stringValue(entry.scope);
    const serverVersion = stringValue(objectValue(entry.serverInfo)?.version);
    const error = stringValue(entry.error);
    const tools = parseClaudeCodeMcpTools(entry.tools);

    servers.push({
      name,
      ...(origin ? { origin } : {}),
      ...(status ? { status } : {}),
      ...(serverVersion ? { serverVersion } : {}),
      ...(error ? { error } : {}),
      tools
    });
  }
  return servers;
}

function parseClaudeCodeMcpTools(rawTools: unknown): RunnerMcpToolEntry[] {
  const tools: RunnerMcpToolEntry[] = [];
  for (const item of arrayValue(rawTools)) {
    const tool = objectValue(item);
    const parsed = parseMcpToolEntry(stringValue(tool?.name), tool);
    if (parsed) tools.push(parsed);
  }
  return tools;
}

async function readOptionalAccountInfo(query: ClaudeCodeQuery, timeoutMs: number): Promise<unknown> {
  if (typeof query.accountInfo !== "function") return undefined;
  try {
    return await withTimeout(Promise.resolve(query.accountInfo()), timeoutMs, "Timed out reading Claude Code account info");
  } catch {
    return undefined;
  }
}
