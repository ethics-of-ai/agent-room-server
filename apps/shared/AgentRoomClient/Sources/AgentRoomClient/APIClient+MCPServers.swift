import Foundation

extension APIClient {
    /// Fetch the connected backend's public MCP server catalog (`GET /api/mcp-servers`).
    ///
    /// A backend that predates this route returns Fastify's route-miss `404`,
    /// which maps to `nil` so clients hide the Tools & MCP pane silently.
    public func fetchMCPServers() async throws -> MCPServerCatalogResponse? {
        try await optionalRouteRequest(["api", "mcp-servers"])
    }

    /// Inspect user-configured and hosted MCP servers reported by one runner
    /// (`GET /api/runners/:runnerKind/mcp-servers`).
    ///
    /// A backend that predates this route returns Fastify's route-miss `404`,
    /// which maps to `nil`. An unregistered runner returns a custom `404`
    /// (`APIClientError.server`), and missing/wrong auth returns
    /// `APIClientError.unauthorized`.
    public func fetchRunnerMCPServers(
        runnerKind: String,
        refresh: Bool = false
    ) async throws -> RunnerMCPServersResponse? {
        let queryItems = refresh ? [URLQueryItem(name: "refresh", value: "true")] : []
        return try await optionalRouteRequest(
            ["api", "runners", runnerKind, "mcp-servers"],
            queryItems: queryItems
        )
    }
}
