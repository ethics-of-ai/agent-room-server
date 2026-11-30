import Foundation

extension APIClient {
    /// The thread's plan, or a nil `plan` when it has none. Bearer-gated like
    /// the transcript because the plan is model-authored content. Read it again
    /// after `AgentPlanChangedEvent`, on reconnect, and when a turn settles; the
    /// event carries only the plan id and revision.
    ///
    /// Neither a `404` nor a `503` is an absent plan, so both throw
    /// `AgentSessionPlanReadError`. A backend that predates plans answers the
    /// route with Fastify's default route-miss body, which becomes
    /// `.unsupportedBackend`; any other `404` is `.sessionNotFound`. A `503`
    /// means the backend is still resolving a plan write and has no
    /// authoritative snapshot, so the caller retries.
    public func fetchAgentSessionPlan(sessionId: String) async throws -> AgentSessionPlanResponse {
        try await codedRefusalRequest(["api", "agent-sessions", sessionId, "plan"]) { statusCode, body in
            Self.planReadError(statusCode: statusCode, body: body)
        }
    }

    private static func planReadError(statusCode: Int, body decoded: CodedRefusalBody?) -> Error {
        let message = decoded?.error ?? decoded?.message ?? "Backend returned HTTP \(statusCode)."
        switch statusCode {
        case 401:
            return APIClientError.unauthorized
        case 404:
            return decoded?.isRouteMiss == true
                ? AgentSessionPlanReadError.unsupportedBackend
                : AgentSessionPlanReadError.sessionNotFound(message)
        case 503:
            return AgentSessionPlanReadError.unavailable(message)
        default:
            return APIClientError.server(decoded?.message ?? message)
        }
    }
}
