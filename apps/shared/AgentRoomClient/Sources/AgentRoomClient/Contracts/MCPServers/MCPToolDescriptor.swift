import Foundation

/// One tool exposed inside an `MCPToolGroupDescriptor`.
public struct MCPToolDescriptor: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var summary: String
    public var readOnly: Bool

    public init(
        id: String,
        name: String,
        summary: String,
        readOnly: Bool
    ) {
        self.id = id
        self.name = name
        self.summary = summary
        self.readOnly = readOnly
    }
}
