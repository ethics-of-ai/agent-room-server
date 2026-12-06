import Foundation

/// One capability group of tools belonging to an `MCPServerDescriptor`.
public struct MCPToolGroupDescriptor: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var summary: String
    public var enabled: Bool
    public var disabledReason: String?
    public var scopeNote: String?
    public var runnerKinds: [String]
    public var tools: [MCPToolDescriptor]

    public init(
        id: String,
        title: String,
        summary: String,
        enabled: Bool,
        disabledReason: String? = nil,
        scopeNote: String? = nil,
        runnerKinds: [String],
        tools: [MCPToolDescriptor]
    ) {
        self.id = id
        self.title = title
        self.summary = summary
        self.enabled = enabled
        self.disabledReason = disabledReason
        self.scopeNote = scopeNote
        self.runnerKinds = runnerKinds
        self.tools = tools
    }
}
