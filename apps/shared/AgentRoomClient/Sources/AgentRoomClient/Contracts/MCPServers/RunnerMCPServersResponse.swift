import Foundation

/// Response payload from `GET /api/runners/:runnerKind/mcp-servers`, listing
/// one runner's user-configured and hosted MCP servers and inspection posture.
public struct RunnerMCPServersResponse: Codable, Hashable, Sendable {
    public static let availableInspection = "available"
    public static let unsupportedInspection = "unsupported"
    public static let unavailableInspection = "unavailable"

    public var schemaVersion: Int
    public var runnerKind: String
    public var scope: String
    public var inspection: String
    public var message: String?
    public var suggestedCommand: String?
    public var inspectedAt: String?
    public var servers: [MCPServerDescriptor]

    public var isAvailable: Bool { inspection == Self.availableInspection }
    public var isUnsupported: Bool { inspection == Self.unsupportedInspection }
    public var isUnavailable: Bool { inspection == Self.unavailableInspection }

    public init(
        schemaVersion: Int,
        runnerKind: String,
        scope: String,
        inspection: String,
        message: String? = nil,
        suggestedCommand: String? = nil,
        inspectedAt: String? = nil,
        servers: [MCPServerDescriptor] = []
    ) {
        self.schemaVersion = schemaVersion
        self.runnerKind = runnerKind
        self.scope = scope
        self.inspection = inspection
        self.message = message
        self.suggestedCommand = suggestedCommand
        self.inspectedAt = inspectedAt
        self.servers = servers
    }
}
