import type { PublicMcpServer, PublicMcpTool, PublicMcpToolGroup } from "../../agentTools/publicCatalog";
import { redactSecrets } from "../../util/redactSecrets";
import { booleanValue, objectValue, stringValue } from "./jsonValues";

export const RUNNER_MCP_SERVERS_SCHEMA_VERSION = 1;
export const RUNNER_MCP_SCOPE_USER_AND_HOSTED = "user_and_hosted";
export const MAX_RUNNER_MCP_SERVERS = 100;
export const MAX_RUNNER_MCP_TOOLS_PER_SERVER = 200;

export const MAX_MCP_SERVER_NAME_CHARS = 128;
export const MAX_MCP_SUMMARY_CHARS = 240;
export const MAX_MCP_DELIVERY_NOTE_CHARS = 300;
export const MAX_MCP_TOOL_NAME_CHARS = 128;
export const MAX_MCP_TOOL_SUMMARY_CHARS = 240;
export const MAX_MCP_SUGGESTED_COMMAND_CHARS = 128;

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const CONTROL_AND_WHITESPACE_PATTERN = /[\u0000-\u001f\u007f\u2028\u2029\s]+/g;

export interface RunnerMcpServersRequest {
  readonly refresh?: boolean;
}

export type RunnerMcpInspectionStatus = "available" | "unsupported" | "unavailable";

export interface RunnerMcpToolEntry {
  readonly name: string;
  readonly description?: string;
  readonly readOnly?: boolean;
}

export interface RunnerMcpServerEntry {
  readonly name: string;
  readonly origin?: string;
  readonly status?: string;
  readonly serverVersion?: string;
  readonly error?: string;
  readonly tools?: readonly RunnerMcpToolEntry[];
}

export interface RunnerMcpServersReport {
  readonly inspection: RunnerMcpInspectionStatus;
  readonly message?: string;
  readonly suggestedCommand?: string;
  readonly inspectedAt?: string;
  readonly servers: readonly RunnerMcpServerEntry[];
  readonly truncated?: boolean;
  /** Internal cache hint: false skips TTL caching (for example, when a runner is signed out). */
  readonly cacheable?: boolean;
}

function toSnakeToken(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function normalizeMcpStatus(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const token = toSnakeToken(raw);
  if (!token) return undefined;
  switch (token) {
    case "needs_auth":
    case "not_logged_in":
    case "unauthenticated":
    case "auth_required":
    case "requires_auth":
      return "needs_auth";
    case "connected":
    case "authenticated":
    case "valid":
    case "running":
      return "connected";
    case "failed":
    case "error":
      return "failed";
    case "pending":
    case "connecting":
      return "pending";
    case "disabled":
      return "disabled";
    default:
      return token;
  }
}

export function normalizeMcpOrigin(raw: string | undefined): string {
  if (!raw) return "runner_connector";
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "claudeai" || trimmed === "claude.ai" || trimmed === "claude_ai") {
    return "claudeai";
  }
  const token = toSnakeToken(raw);
  if (!token || token === "built_in") {
    return "runner_connector";
  }
  return token;
}

export function sanitizeMcpText(raw: string | undefined, maxLength: number): string | undefined {
  if (!raw) return undefined;
  const cleaned = redactSecrets(raw).replace(CONTROL_AND_WHITESPACE_PATTERN, " ").trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxLength) return cleaned;
  if (maxLength <= 3) return cleaned.slice(0, maxLength);
  return `${cleaned.slice(0, maxLength - 3).trimEnd()}...`;
}

export function sanitizeMcpSuggestedCommand(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = redactSecrets(raw).replace(CONTROL_AND_WHITESPACE_PATTERN, " ").trim();
  if (!cleaned || cleaned.length > MAX_MCP_SUGGESTED_COMMAND_CHARS) return undefined;
  return cleaned;
}

function originPhrase(origin: string): string {
  switch (origin) {
    case "claudeai":
      return "claude.ai connector";
    case "user":
      return "user configuration";
    case "plugin":
      return "plugin";
    case "managed":
      return "managed configuration";
    case "enterprise":
      return "enterprise configuration";
    case "runner_connector":
      return "runner connector";
    default:
      return origin.replace(/_/g, " ");
  }
}

function buildServerSummary(
  status: string | undefined,
  origin: string,
  runnerDisplayName: string
): string {
  const source = originPhrase(origin);
  let sentence: string;
  switch (status) {
    case "connected":
      sentence = `Connected via ${runnerDisplayName} (${source}).`;
      break;
    case "needs_auth":
      sentence = `Sign-in required in ${runnerDisplayName} (${source}).`;
      break;
    case "failed":
      sentence = `Failed to connect via ${runnerDisplayName} (${source}).`;
      break;
    case "pending":
      sentence = `Connecting via ${runnerDisplayName} (${source}).`;
      break;
    case "disabled":
      sentence = `Disabled in ${runnerDisplayName} (${source}).`;
      break;
    default:
      sentence = status
        ? `Status ${status.replace(/_/g, " ")} via ${runnerDisplayName} (${source}).`
        : `Reported by ${runnerDisplayName} (${source}).`;
      break;
  }
  return sanitizeMcpText(sentence, MAX_MCP_SUMMARY_CHARS) ?? `Reported by ${runnerDisplayName}.`;
}

export function parseMcpToolEntry(
  name: string | undefined,
  rawTool: unknown
): RunnerMcpToolEntry | undefined {
  if (!name) return undefined;
  const tool = objectValue(rawTool);
  const description = stringValue(tool?.description);
  const annotations = objectValue(tool?.annotations);
  const readOnly = booleanValue(annotations?.readOnly) ?? booleanValue(annotations?.readOnlyHint);
  return {
    name,
    ...(description ? { description } : {}),
    ...(readOnly !== undefined ? { readOnly } : {})
  };
}

function buildDeliverySummary(
  status: string | undefined,
  serverVersion: string | undefined,
  error: string | undefined
): string | undefined {
  if (status === "failed") {
    const safeError = sanitizeMcpText(error, MAX_MCP_DELIVERY_NOTE_CHARS);
    if (safeError) {
      return safeError;
    }
  }
  const safeVersion = sanitizeMcpText(serverVersion, 64);
  if (safeVersion) {
    return sanitizeMcpText(`Server version ${safeVersion}.`, MAX_MCP_DELIVERY_NOTE_CHARS);
  }
  return undefined;
}

function deduplicateId(base: string, counts: Map<string, number>): string {
  const count = (counts.get(base) ?? 0) + 1;
  counts.set(base, count);
  return count === 1 ? base : `${base}#${count}`;
}

export function projectRunnerMcpServers(
  runnerKind: string,
  runnerDisplayName: string,
  entries: readonly RunnerMcpServerEntry[]
): { servers: PublicMcpServer[]; truncated: boolean } {
  let truncated = false;
  const serverIdCounts = new Map<string, number>();
  const servers: PublicMcpServer[] = [];

  for (const entry of entries) {
    const name = sanitizeMcpText(entry.name, MAX_MCP_SERVER_NAME_CHARS);
    if (!name) continue;
    if (servers.length >= MAX_RUNNER_MCP_SERVERS) {
      truncated = true;
      break;
    }

    const serverId = deduplicateId(`${runnerKind}:${name}`, serverIdCounts);
    const origin = normalizeMcpOrigin(entry.origin);
    const status = normalizeMcpStatus(entry.status);
    const summary = buildServerSummary(status, origin, runnerDisplayName);
    const deliverySummary = buildDeliverySummary(status, entry.serverVersion, entry.error);

    const toolIdCounts = new Map<string, number>();
    const tools: PublicMcpTool[] = [];
    for (const rawTool of entry.tools ?? []) {
      const toolName = sanitizeMcpText(rawTool.name, MAX_MCP_TOOL_NAME_CHARS);
      if (!toolName) continue;
      if (tools.length >= MAX_RUNNER_MCP_TOOLS_PER_SERVER) {
        truncated = true;
        break;
      }
      const toolId = deduplicateId(`${serverId}:${toolName}`, toolIdCounts);
      const toolSummary =
        sanitizeMcpText(rawTool.description, MAX_MCP_TOOL_SUMMARY_CHARS) ?? "No description provided.";
      tools.push({
        id: toolId,
        name: toolName,
        summary: toolSummary,
        readOnly: rawTool.readOnly === true
      });
    }

    const groups: PublicMcpToolGroup[] =
      tools.length > 0
        ? [
            {
              id: "tools",
              title: "Tools",
              summary: "Tools reported by this MCP server.",
              enabled: status !== "disabled",
              runnerKinds: [runnerKind],
              tools
            }
          ]
        : [];

    servers.push({
      id: serverId,
      name,
      origin,
      ...(status ? { status } : {}),
      summary,
      ...(deliverySummary ? { deliverySummary } : {}),
      runnerKinds: [runnerKind],
      groups
    });
  }

  return { servers, truncated };
}

/**
 * In-memory TTL cache for a runner's MCP server inspection. Deduplicates
 * concurrent probes, honors explicit refresh requests, and never caches
 * `"unavailable"` reports, `cacheable: false` reports (such as signed-out
 * caveats), or rejected promises so retries observe fixes.
 */
export class CachedRunnerMcpDiscovery {
  private cached?: { report: RunnerMcpServersReport; expiresAtMs: number };
  private inFlight?: Promise<RunnerMcpServersReport>;

  constructor(
    private readonly loader: () => Promise<RunnerMcpServersReport>,
    private readonly ttlMs = DEFAULT_CACHE_TTL_MS,
    private readonly now: () => number = Date.now
  ) {}

  async read(request?: RunnerMcpServersRequest): Promise<RunnerMcpServersReport> {
    if (!request?.refresh) {
      if (this.cached && this.now() < this.cached.expiresAtMs) {
        return this.cached.report;
      }
      if (this.inFlight) {
        return this.inFlight;
      }
    }

    const run = this.loader().then(
      (report) => {
        if (this.inFlight === run) this.inFlight = undefined;
        if (report.inspection !== "unavailable" && report.cacheable !== false) {
          this.cached = { report, expiresAtMs: this.now() + this.ttlMs };
        } else if (request?.refresh || report.cacheable === false) {
          this.cached = undefined;
        }
        return report;
      },
      (error: unknown) => {
        if (this.inFlight === run) this.inFlight = undefined;
        throw error;
      }
    );
    this.inFlight = run;
    return run;
  }
}
