import Foundation

extension APIClient {
    /// Each turn's stored checklist, for the latest 100 turns that have one,
    /// oldest first. Bearer-gated like the transcript because item text is
    /// model-authored. It includes a running turn's current checklist.
    ///
    /// A backend that predates the route answers with Fastify's route-miss
    /// `404`, which reads as no stored checklists. The route's own `404` means
    /// the session is gone and throws.
    public func fetchAgentSessionChecklists(sessionId: String) async throws -> [TurnChecklist] {
        let response: AgentSessionChecklistsResponse? = try await optionalRouteRequest(
            ["api", "agent-sessions", sessionId, "checklists"]
        )
        return response?.checklists ?? []
    }
}
