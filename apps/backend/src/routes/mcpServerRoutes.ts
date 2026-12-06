import type { FastifyInstance } from "fastify";
import { publicMcpServerCatalog } from "../agentTools/publicCatalog";
import type { ServiceConfig } from "../domain/models";

/**
 * `GET /api/mcp-servers` is an ungated, additive posture read returning the
 * built-in AgentRoom MCP server catalog, active feature gates, and supporting
 * runners. Matches the trust posture of `GET /api/config` and `GET /api/runners`.
 */
export async function registerMcpServerRoutes(
  app: FastifyInstance,
  deps: { config: ServiceConfig }
): Promise<void> {
  app.get("/api/mcp-servers", async () => publicMcpServerCatalog(deps.config));
}
