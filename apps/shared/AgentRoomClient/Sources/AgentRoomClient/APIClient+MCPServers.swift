import Foundation

extension APIClient {
    /// Fetch the connected backend's public MCP server catalog (`GET /api/mcp-servers`).
    ///
    /// A backend that predates this route returns Fastify's route-miss `404`,
    /// which maps to `nil` so clients hide the Tools & MCP pane silently.
    public func fetchMCPServers() async throws -> MCPServerCatalogResponse? {
        try await optionalRouteRequest(["api", "mcp-servers"])
    }
}
