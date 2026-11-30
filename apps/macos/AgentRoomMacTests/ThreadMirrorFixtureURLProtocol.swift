import Foundation
@testable import AgentRoomMac

final class ThreadMirrorFixtureURLProtocol: URLProtocol {
    static func apiClient(scenario: String) -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ThreadMirrorFixtureURLProtocol.self]
        guard let url = URL(string: "http://\(scenario).invalid") else { preconditionFailure("Invalid fixture URL") }
        return APIClient(serverBaseURL: url, authToken: "",
                         urlSession: URLSession(configuration: config))
    }

    @MainActor private static var heldResponses: [URL: ResponseGate] = [:]

    @MainActor
    static func holdNext(_ path: String, scenario: String) -> ResponseGate {
        let gate = ResponseGate()
        heldResponses[URL(string: "http://\(scenario).invalid\(path)")!] = gate
        return gate
    }

    @MainActor
    final class ResponseGate {
        private var continuation: CheckedContinuation<Void, Never>?
        private var released = false

        fileprivate func wait() async {
            guard !released else { return }
            await withCheckedContinuation { continuation = $0 }
        }

        func release() {
            released = true
            continuation?.resume()
            continuation = nil
        }
    }

    /// A parent with an open and a closed child, an unrelated thread, and a
    /// child whose parent session is gone, in no particular order.
    private static let familySessions = """
    {"sessions":[\
    {"id":"parent","workspaceId":"w","workspacePath":"/tmp/repo","runnerKind":"codex","title":"Parent","status":"idle",\
    "turnCount":1,"createdAt":"2026-10-31T10:00:00Z","updatedAt":"2026-10-31T10:00:00Z"},\
    {"id":"orphan","workspaceId":"w-orphan","workspacePath":"/tmp/wt/orphan","runnerKind":"codex","title":"Orphan","status":"idle",\
    "turnCount":1,"createdAt":"2026-10-31T08:00:00Z","updatedAt":"2026-10-31T08:00:00Z",\
    "parent":{"sessionId":"deleted-parent","workspaceId":"w"},"closedAt":"2026-10-31T08:30:00Z"},\
    {"id":"child-open","workspaceId":"w-open","workspacePath":"/tmp/wt/open","runnerKind":"codex","title":"Open child",\
    "status":"running","activeTurnId":"t1","turnCount":1,"createdAt":"2026-10-31T11:00:00Z","updatedAt":"2026-10-31T12:00:00Z",\
    "parent":{"sessionId":"parent","workspaceId":"w"}},\
    {"id":"other","workspaceId":"w","workspacePath":"/tmp/repo","runnerKind":"claude_code","title":"Other","status":"idle",\
    "turnCount":2,"createdAt":"2026-10-31T11:00:00Z","updatedAt":"2026-10-31T11:00:00Z"},\
    {"id":"child-closed","workspaceId":"w-closed","workspacePath":"/tmp/wt/closed","gitBranch":"agentroom/closed-1a2b3c4d",\
    "runnerKind":"codex","title":"Closed child","status":"idle","turnCount":1,"createdAt":"2026-10-31T09:00:00Z",\
    "updatedAt":"2026-10-31T09:00:00Z","parent":{"sessionId":"parent","workspaceId":"w"},"closedAt":"2026-10-31T09:30:00Z"}\
    ]}
    """

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        Task { @MainActor in
            if let gate = Self.heldResponses.removeValue(forKey: url) {
                await gate.wait()
            }
            respond(to: url)
        }
    }

    private func respond(to url: URL) {
        let failed = url.host == "failure.invalid" || (url.host == "checklist-failure.invalid" && url.path.hasSuffix("/checklists"))
        let body: String
        switch url.path {
        case "/api/status":
            body = #"{"runnerKind":"codex","uptimeSeconds":0,"sessions":[],"activeSessionIds":[],"recentEvents":[],"metrics":{"totalTokens":0,"totalSessions":1,"runningSessions":0,"completedTurns":0,"failedTurns":0,"cancelledTurns":0,"inputTokens":0,"outputTokens":0}}"#
        case "/api/agent-sessions":
            switch url.host {
            case "removed.invalid": body = #"{"sessions":[]}"#
            case "family.invalid": body = Self.familySessions
            default: body = #"{"sessions":[{"id":"one","workspaceId":"w","workspacePath":"/tmp/fixture","runnerKind":"codex","title":"Fixture","status":"idle","turnCount":0,"createdAt":"2026-10-01T00:00:00Z","updatedAt":"2026-10-01T00:00:00Z"}]}"#
            }
        case let path where path.hasSuffix("/checklists"):
            body = #"{"checklists":[{"turnId":"turn-1","explanation":null,"items":[{"text":"Read 🧪","status":"completed"},{"text":"Write","status":"pending"}],"truncated":false,"updatedAt":"2026-10-01T00:00:00Z"}]}"#
        case let path where path.hasSuffix("/plan") && url.host == "resumed.invalid":
            body = #"{"schemaVersion":1,"plan":{"id":"replacement","revision":1,"objective":"Verify","completionCriteria":"Tests pass","steps":[],"status":"running","createdAt":"t","updatedAt":"t"}}"#
        case let path where path.hasSuffix("/plan"):
            body = #"{"schemaVersion":1,"plan":null}"#
        default:
            body = #"{"messages":[{"id":"m1","sessionId":"one","turnId":"turn-1","role":"user","content":"Go","status":"sent","at":"2026-10-01T00:00:00Z"}]}"#
        }
        guard let response = HTTPURLResponse(url: url, statusCode: failed ? 500 : 200,
                                             httpVersion: nil, headerFields: ["Content-Type": "application/json"]) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((failed ? #"{"error":"fixture refresh failed"}"# : body).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
