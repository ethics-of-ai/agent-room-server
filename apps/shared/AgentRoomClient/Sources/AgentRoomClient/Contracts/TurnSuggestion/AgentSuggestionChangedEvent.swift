import Foundation

/// `agent_suggestion_changed`: the backend published or cleared a session's
/// turn suggestion. Ids only; the text is read from
/// `GET /api/agent-sessions/:id/suggestion`. A nil `suggestionId` means the
/// suggestion was cleared, so a client drops its copy without a read.
public struct AgentSuggestionChangedEvent: Codable, Hashable, Sendable {
    public static let eventType = "agent_suggestion_changed"

    public var schemaVersion: Int
    public var sessionId: String
    public var suggestionId: String?

    public init(schemaVersion: Int, sessionId: String, suggestionId: String?) {
        self.schemaVersion = schemaVersion
        self.sessionId = sessionId
        self.suggestionId = suggestionId
    }

    /// The typed payload, or nil for another event type or a payload missing a
    /// required field. `suggestionId` must be a string or null: an absent key
    /// or another type is rejected, so a malformed event cannot read as a clear.
    public init?(event: AgentRoomEvent) {
        guard event.type == Self.eventType,
              let object = event.payload.objectValue,
              let schemaVersion = object["schemaVersion"]?.intValue,
              let sessionId = object["sessionId"]?.stringValue,
              let suggestion = object["suggestionId"] else {
            return nil
        }
        if let suggestionId = suggestion.stringValue {
            self.init(schemaVersion: schemaVersion, sessionId: sessionId, suggestionId: suggestionId)
        } else if suggestion == .null {
            self.init(schemaVersion: schemaVersion, sessionId: sessionId, suggestionId: nil)
        } else {
            return nil
        }
    }
}
