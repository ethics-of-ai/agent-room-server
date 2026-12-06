import Foundation

extension APIClient {
    /// The session's turn suggestion, or nil when it has none. Bearer-gated
    /// like the transcript because the text is model-authored. Read it again
    /// after `AgentSuggestionChangedEvent` names an id, on reconnect, and when
    /// a turn settles.
    ///
    /// A backend that predates the route answers with Fastify's route-miss
    /// `404`, which reads as no suggestion. The route's own `404` means the
    /// session is gone and throws.
    public func fetchAgentSessionSuggestion(sessionId: String) async throws -> TurnSuggestion? {
        let response: AgentSessionSuggestionResponse? = try await optionalRouteRequest(
            ["api", "agent-sessions", sessionId, "suggestion"]
        )
        return response?.suggestion
    }

    /// Clear the suggestion in every window. An id that is no longer current
    /// succeeds and changes nothing, and so does a backend without the route.
    public func dismissAgentSessionSuggestion(sessionId: String, suggestionId: String) async throws {
        let _: AgentSessionSuggestionResponse? = try await optionalRouteRequest(
            ["api", "agent-sessions", sessionId, "suggestion", "dismiss"],
            method: "POST",
            body: JSONEncoder().encode(["suggestionId": suggestionId])
        )
    }
}
