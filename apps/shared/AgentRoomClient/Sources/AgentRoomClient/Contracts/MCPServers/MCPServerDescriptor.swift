import Foundation

/// One MCP server entry from `GET /api/mcp-servers`.
///
/// `origin` and `status` remain open strings so future runner-brought servers
/// and live connection statuses decode cleanly on older clients.
public struct MCPServerDescriptor: Codable, Hashable, Identifiable, Sendable {
    /// Origin token used by AgentRoom's built-in MCP server entries.
    public static let builtInOrigin = "built_in"

    public var id: String
    public var name: String
    public var origin: String
    public var status: String?
    public var summary: String
    public var deliverySummary: String?
    public var runnerKinds: [String]
    public var groups: [MCPToolGroupDescriptor]

    /// Whether this entry represents a built-in AgentRoom MCP server.
    public var isBuiltIn: Bool {
        origin == Self.builtInOrigin
    }

    /// Total number of tools declared across all groups on this server.
    public var toolCount: Int {
        groups.reduce(0) { $0 + $1.tools.count }
    }

    /// Number of tools belonging to currently enabled groups on this server.
    public var activeToolCount: Int {
        groups.filter(\.enabled).reduce(0) { $0 + $1.tools.count }
    }

    public init(
        id: String,
        name: String,
        origin: String,
        status: String? = nil,
        summary: String,
        deliverySummary: String? = nil,
        runnerKinds: [String],
        groups: [MCPToolGroupDescriptor]
    ) {
        self.id = id
        self.name = name
        self.origin = origin
        self.status = status
        self.summary = summary
        self.deliverySummary = deliverySummary
        self.runnerKinds = runnerKinds
        self.groups = groups
    }
}
