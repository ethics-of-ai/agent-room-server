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
        do {
            let response: AgentSessionSuggestionResponse = try await codedRefusalRequest(
                ["api", "agent-sessions", sessionId, "suggestion"]
            ) { statusCode, body in
                Self.suggestionError(statusCode: statusCode, body: body)
            }
            return response.suggestion
        } catch is SuggestionRouteMiss {
            return nil
        }
    }

    /// Clear the suggestion in every window. An id that is no longer current
    /// succeeds and changes nothing, and so does a backend without the route.
    public func dismissAgentSessionSuggestion(sessionId: String, suggestionId: String) async throws {
        do {
            let _: AgentSessionSuggestionResponse = try await codedRefusalRequest(
                ["api", "agent-sessions", sessionId, "suggestion", "dismiss"],
                method: "POST",
                body: JSONEncoder().encode(["suggestionId": suggestionId])
            ) { statusCode, body in
                Self.suggestionError(statusCode: statusCode, body: body)
            }
        } catch is SuggestionRouteMiss {
            return
        }
    }

    /// The route is absent, so the backend holds no suggestion.
    private struct SuggestionRouteMiss: Error {}

    private static func suggestionError(statusCode: Int, body decoded: CodedRefusalBody?) -> Error {
        switch statusCode {
        case 401:
            return APIClientError.unauthorized
        case 404 where decoded?.isRouteMiss == true:
            return SuggestionRouteMiss()
        default:
            return APIClientError.server(decoded?.error ?? decoded?.message ?? "Backend returned HTTP \(statusCode).")
        }
    }
}
