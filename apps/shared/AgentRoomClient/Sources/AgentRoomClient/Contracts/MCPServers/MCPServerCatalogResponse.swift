import Foundation

/// Response payload from `GET /api/mcp-servers`, listing the MCP servers and
/// built-in tool groups exposed by the connected backend.
public struct MCPServerCatalogResponse: Codable, Hashable, Sendable {
    public var schemaVersion: Int
    public var servers: [MCPServerDescriptor]

    public init(schemaVersion: Int, servers: [MCPServerDescriptor]) {
        self.schemaVersion = schemaVersion
        self.servers = servers
    }
}
