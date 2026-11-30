import Foundation

/// `GET /api/agent-sessions/:id/suggestion`, and the answer to a dismissal.
/// `suggestion` is nil when the session has none.
public struct AgentSessionSuggestionResponse: Codable, Hashable, Sendable {
    public var schemaVersion: Int
    public var suggestion: TurnSuggestion?

    public init(schemaVersion: Int, suggestion: TurnSuggestion?) {
        self.schemaVersion = schemaVersion
        self.suggestion = suggestion
    }
}
