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
        do {
            let response: AgentSessionChecklistsResponse = try await codedRefusalRequest(
                ["api", "agent-sessions", sessionId, "checklists"]
            ) { statusCode, body in
                Self.checklistReadError(statusCode: statusCode, body: body)
            }
            return response.checklists
        } catch is ChecklistRouteMiss {
            return []
        }
    }

    /// The route is absent, so the backend stores no checklists to read.
    private struct ChecklistRouteMiss: Error {}

    private static func checklistReadError(statusCode: Int, body decoded: CodedRefusalBody?) -> Error {
        switch statusCode {
        case 401:
            return APIClientError.unauthorized
        case 404 where decoded?.isRouteMiss == true:
            return ChecklistRouteMiss()
        default:
            return APIClientError.server(decoded?.error ?? decoded?.message ?? "Backend returned HTTP \(statusCode).")
        }
    }
}
