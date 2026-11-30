import Foundation

/// One next step the agent offered when its turn finished, read from
/// `GET /api/agent-sessions/:id/suggestion`. The payload decides the
/// presentation: `options` asks for a card under the finished turn, `draft`
/// asks for text offered in the empty composer, and both ask for both.
///
/// Every string is model-authored. Nothing here is sent until the person taps
/// a button or sends the draft. Decoding ignores unknown fields, and `source`
/// is an open string, so a newer backend's additions do not break the read.
public struct TurnSuggestion: Codable, Hashable, Identifiable, Sendable {
    /// One card button. `message` is sent as the person's next turn when they
    /// tap it, so the card shows it in full beside `label`.
    public struct Option: Codable, Hashable, Sendable {
        public var label: String
        public var message: String

        public init(label: String, message: String) {
            self.label = label
            self.message = message
        }
    }

    public var id: String
    public var sessionId: String
    /// The turn that produced it.
    public var turnId: String
    public var createdAt: String
    /// Names the producer. `agent_tool` today.
    public var source: String
    public var draft: String?
    /// The card's heading. Present exactly when `options` is.
    public var question: String?
    public var options: [Option]?

    /// Whether there is a button to show. A suggestion without one has only a draft.
    public var hasOptions: Bool { options?.isEmpty == false }

    public init(
        id: String,
        sessionId: String,
        turnId: String,
        createdAt: String,
        source: String,
        draft: String? = nil,
        question: String? = nil,
        options: [Option]? = nil
    ) {
        self.id = id
        self.sessionId = sessionId
        self.turnId = turnId
        self.createdAt = createdAt
        self.source = source
        self.draft = draft
        self.question = question
        self.options = options
    }
}
