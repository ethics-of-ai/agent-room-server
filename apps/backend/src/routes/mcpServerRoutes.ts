import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { publicMcpServerCatalog, type PublicMcpServer } from "../agentTools/publicCatalog";
import type { AgentRunnerKind, ServiceConfig } from "../domain/models";
import { agentRunnerKindSchema } from "../domain/schemas";
import type { AgentRunner } from "../runner/AgentRunner";
import { isRegisteredRunnerKind, runnerDescriptor } from "../runner/registry";
import {
  MAX_MCP_DELIVERY_NOTE_CHARS,
  RUNNER_MCP_SCOPE_USER_AND_HOSTED,
  RUNNER_MCP_SERVERS_SCHEMA_VERSION,
  projectRunnerMcpServers,
  sanitizeMcpSuggestedCommand,
  sanitizeMcpText,
  type RunnerMcpInspectionStatus
} from "../runner/shared/mcpDiscovery";
import { authorizedForRead } from "./readAuthorization";

export interface PublicRunnerMcpServersResponse {
  readonly schemaVersion: typeof RUNNER_MCP_SERVERS_SCHEMA_VERSION;
  readonly runnerKind: string;
  readonly scope: string;
  readonly inspection: RunnerMcpInspectionStatus;
  readonly message?: string;
  readonly suggestedCommand?: string;
  readonly inspectedAt?: string;
  readonly servers: readonly PublicMcpServer[];
}

const runnerMcpServersQuerySchema = z.object({
  refresh: z.enum(["true", "false"]).optional()
});

const UNSUPPORTED_MESSAGE = "This runner does not expose a live MCP server inspection API.";
const TRUNCATION_NOTE = "Some MCP servers or tools were omitted due to size limits.";

/**
 * Registers MCP server inspection routes:
 * - `GET /api/mcp-servers`: ungated posture read for AgentRoom's built-in tool
 *   catalog (spawns no child processes).
 * - `GET /api/runners/:runnerKind/mcp-servers`: bearer-authenticated on-demand
 *   read for one runner's user-configured and hosted MCP servers.
 */
export async function registerMcpServerRoutes(
  app: FastifyInstance,
  deps: { config: ServiceConfig; runners?: Partial<Record<AgentRunnerKind, AgentRunner>> }
): Promise<void> {
  app.get("/api/mcp-servers", async () => publicMcpServerCatalog(deps.config));

  app.get("/api/runners/:runnerKind/mcp-servers", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, deps.config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }

    const parsedQuery = runnerMcpServersQuerySchema.safeParse(request.query);
    if (!parsedQuery.success) {
      return reply.code(400).send({ error: "Invalid MCP servers query" });
    }

    const rawKind = (request.params as { runnerKind?: string }).runnerKind ?? "";
    const parsedKind = agentRunnerKindSchema.safeParse(rawKind);
    if (!parsedKind.success || !isRegisteredRunnerKind(parsedKind.data)) {
      const safeKind = sanitizeMcpText(rawKind, 64) ?? "unknown";
      return reply.code(404).send({ error: `Runner kind "${safeKind}" is not registered` });
    }

    const runnerKind = parsedKind.data;
    const runner = deps.runners?.[runnerKind];
    if (!runner) {
      return reply.code(404).send({ error: `Runner kind "${runnerKind}" is not registered` });
    }

    if (typeof runner.listMcpServers !== "function") {
      const unsupported: PublicRunnerMcpServersResponse = {
        schemaVersion: RUNNER_MCP_SERVERS_SCHEMA_VERSION,
        runnerKind,
        scope: RUNNER_MCP_SCOPE_USER_AND_HOSTED,
        inspection: "unsupported",
        message: UNSUPPORTED_MESSAGE,
        servers: []
      };
      return unsupported;
    }

    const descriptor = runnerDescriptor(runnerKind);
    const refresh = parsedQuery.data.refresh === "true";

    try {
      const report = await runner.listMcpServers({ refresh });
      const projected = projectRunnerMcpServers(runnerKind, descriptor.displayName, report.servers);
      const truncated = projected.truncated || report.truncated === true;
      const baseMessage = sanitizeMcpText(report.message, MAX_MCP_DELIVERY_NOTE_CHARS);
      const suggestedCommand = sanitizeMcpSuggestedCommand(report.suggestedCommand);
      const combinedMessage = truncated
        ? baseMessage
          ? sanitizeMcpText(`${baseMessage} ${TRUNCATION_NOTE}`, MAX_MCP_DELIVERY_NOTE_CHARS)
          : TRUNCATION_NOTE
        : baseMessage;

      const payload: PublicRunnerMcpServersResponse = {
        schemaVersion: RUNNER_MCP_SERVERS_SCHEMA_VERSION,
        runnerKind,
        scope: RUNNER_MCP_SCOPE_USER_AND_HOSTED,
        inspection: report.inspection,
        ...(combinedMessage ? { message: combinedMessage } : {}),
        ...(suggestedCommand ? { suggestedCommand } : {}),
        ...(report.inspectedAt ? { inspectedAt: report.inspectedAt } : {}),
        servers: projected.servers
      };
      return payload;
    } catch (error) {
      const safeMessage =
        sanitizeMcpText(error instanceof Error ? error.message : String(error), MAX_MCP_DELIVERY_NOTE_CHARS) ??
        "Failed to inspect runner MCP servers.";
      const unavailable: PublicRunnerMcpServersResponse = {
        schemaVersion: RUNNER_MCP_SERVERS_SCHEMA_VERSION,
        runnerKind,
        scope: RUNNER_MCP_SCOPE_USER_AND_HOSTED,
        inspection: "unavailable",
        message: safeMessage,
        inspectedAt: new Date().toISOString(),
        servers: []
      };
      return unavailable;
    }
  });
}
