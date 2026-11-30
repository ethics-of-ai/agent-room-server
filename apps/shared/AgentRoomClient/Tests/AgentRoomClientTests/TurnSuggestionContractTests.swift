import Foundation
import XCTest
@testable import AgentRoomClient

final class TurnSuggestionContractTests: XCTestCase {
    // apps/backend/test/turnSuggestionSwiftContract.test.ts validates the
    // fixture between these markers against the backend's suggestion schema.
    // BEGIN SUGGESTION READ FIXTURE
    private static let suggestionReadFixture = """
    {"schemaVersion":1,"suggestion":{"id":"0b0f6f0e-6a53-4a6e-9a43-6f3f3a1f8f1d","sessionId":"agent-session-1","turnId":"agent-turn-7","createdAt":"2026-11-29T03:15:20.000Z","source":"agent_tool","question":"Run the full test suite?","options":[{"label":"Run tests 🧪","message":"Run the full test suite\\nand fix what fails."},{"label":"Skip","message":"Skip the tests and open the pull request."}],"draft":"Now update the changelog."}}
    """
    // END SUGGESTION READ FIXTURE

    func testDecodesACardWithADraft() throws {
        let response = try JSONDecoder().decode(AgentSessionSuggestionResponse.self, from: Data(Self.suggestionReadFixture.utf8))
        XCTAssertEqual(response.schemaVersion, 1)
        let suggestion = try XCTUnwrap(response.suggestion)
        XCTAssertEqual(suggestion.id, "0b0f6f0e-6a53-4a6e-9a43-6f3f3a1f8f1d")
        XCTAssertEqual(suggestion.sessionId, "agent-session-1")
        XCTAssertEqual(suggestion.turnId, "agent-turn-7")
        XCTAssertEqual(suggestion.source, "agent_tool")
        XCTAssertEqual(suggestion.question, "Run the full test suite?")
        XCTAssertEqual(suggestion.options?.map(\.label), ["Run tests 🧪", "Skip"])
        XCTAssertEqual(suggestion.options?.first?.message, "Run the full test suite\nand fix what fails.")
        XCTAssertEqual(suggestion.draft, "Now update the changelog.")
        // The backend bounds text in UTF-16 code units, as JavaScript counts.
        XCTAssertEqual(suggestion.options?.first?.label.utf16.count, 12)
        let reencoded = try JSONDecoder().decode(AgentSessionSuggestionResponse.self, from: JSONEncoder().encode(response))
        XCTAssertEqual(reencoded, response)
    }

    func testDecodesAbsenceADraftAloneAndUnknownFields() throws {
        let absent = try JSONDecoder().decode(AgentSessionSuggestionResponse.self, from: Data(#"{"schemaVersion":1,"suggestion":null}"#.utf8))
        XCTAssertNil(absent.suggestion)

        // A newer backend may add fields and name a producer this client does not know.
        let json = """
        {"schemaVersion":2,"later":true,"suggestion":{"id":"s1","sessionId":"a","turnId":"t","createdAt":"2026-11-29T03:15:20.000Z","source":"claude_native","draft":"Next","confidence":0.4,"options":null}}
        """
        let suggestion = try XCTUnwrap(JSONDecoder().decode(AgentSessionSuggestionResponse.self, from: Data(json.utf8)).suggestion)
        XCTAssertEqual(suggestion.source, "claude_native")
        XCTAssertEqual(suggestion.draft, "Next")
        XCTAssertNil(suggestion.question)
        XCTAssertNil(suggestion.options)
    }

    func testEventDecodesAPublishAndAClear() throws {
        let published = try event(#"{"schemaVersion":1,"sessionId":"agent-session-1","suggestionId":"s1","later":true}"#)
        XCTAssertEqual(
            AgentSuggestionChangedEvent(event: published),
            AgentSuggestionChangedEvent(schemaVersion: 1, sessionId: "agent-session-1", suggestionId: "s1")
        )
        let cleared = try event(#"{"schemaVersion":1,"sessionId":"agent-session-1","suggestionId":null}"#)
        XCTAssertEqual(
            AgentSuggestionChangedEvent(event: cleared),
            AgentSuggestionChangedEvent(schemaVersion: 1, sessionId: "agent-session-1", suggestionId: nil)
        )
    }

    func testEventRejectsOtherTypesAndMalformedPayloads() throws {
        XCTAssertEqual(AgentSuggestionChangedEvent.eventType, "agent_suggestion_changed")
        let valid = #"{"schemaVersion":1,"sessionId":"agent-session-1","suggestionId":"s1"}"#
        XCTAssertNil(AgentSuggestionChangedEvent(event: try event(valid, type: "agent_plan_changed")))
        // A missing or mistyped id must not read as a clear.
        XCTAssertNil(AgentSuggestionChangedEvent(event: try event(#"{"schemaVersion":1,"sessionId":"agent-session-1"}"#)))
        XCTAssertNil(AgentSuggestionChangedEvent(event: try event(#"{"schemaVersion":1,"sessionId":"agent-session-1","suggestionId":7}"#)))
        XCTAssertNil(AgentSuggestionChangedEvent(event: try event(#"{"schemaVersion":1,"suggestionId":"s1"}"#)))
        XCTAssertNil(AgentSuggestionChangedEvent(event: try event(#"{"sessionId":"agent-session-1","suggestionId":"s1"}"#)))
    }

    func testReadUsesAuthenticatedSessionRoute() async throws {
        ContractStubURLProtocol.respond(status: 200, body: Self.suggestionReadFixture)
        let suggestion = try await ContractStubURLProtocol.makeClient().fetchAgentSessionSuggestion(sessionId: "agent-session-1")
        let request = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(request.url?.path, "/base/api/agent-sessions/agent-session-1/suggestion")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
        XCTAssertEqual(suggestion?.options?.count, 2)
    }

    func testDismissPostsTheSuggestionId() async throws {
        ContractStubURLProtocol.respond(status: 200, body: #"{"schemaVersion":1,"suggestion":null}"#)
        try await ContractStubURLProtocol.makeClient().dismissAgentSessionSuggestion(sessionId: "agent-session-1", suggestionId: "s1")
        let request = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(request.url?.path, "/base/api/agent-sessions/agent-session-1/suggestion/dismiss")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try JSONDecoder().decode([String: String].self, from: try XCTUnwrap(ContractStubURLProtocol.body))
        XCTAssertEqual(body, ["suggestionId": "s1"])
    }

    func testOlderBackendRouteMissReadsAsNoSuggestion() async throws {
        ContractStubURLProtocol.respond(status: 404, body: """
        {"message":"Route GET:/api/agent-sessions/agent-session-1/suggestion not found","error":"Not Found","statusCode":404}
        """)
        let suggestion = try await ContractStubURLProtocol.makeClient().fetchAgentSessionSuggestion(sessionId: "agent-session-1")
        XCTAssertNil(suggestion)

        ContractStubURLProtocol.respond(status: 404, body: """
        {"message":"Route POST:/api/agent-sessions/agent-session-1/suggestion/dismiss not found","error":"Not Found","statusCode":404}
        """)
        try await ContractStubURLProtocol.makeClient().dismissAgentSessionSuggestion(sessionId: "agent-session-1", suggestionId: "s1")
    }

    func testUnknownSessionAndRejectedTokenThrow() async throws {
        ContractStubURLProtocol.respond(status: 404, body: #"{"error":"Agent session was not found"}"#)
        do {
            _ = try await ContractStubURLProtocol.makeClient().fetchAgentSessionSuggestion(sessionId: "agent-session-1")
            XCTFail("An unknown session must throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .server("Agent session was not found"))
        }
        ContractStubURLProtocol.respond(status: 401, body: #"{"error":"Unauthorized"}"#)
        do {
            try await ContractStubURLProtocol.makeClient().dismissAgentSessionSuggestion(sessionId: "agent-session-1", suggestionId: "s1")
            XCTFail("A 401 must throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .unauthorized)
        }
    }

    private func event(_ payload: String, type: String = AgentSuggestionChangedEvent.eventType) throws -> AgentRoomEvent {
        let json = #"{"id":"event-1","type":"\#(type)","at":"2026-11-29T03:15:20.000Z","payload":\#(payload)}"#
        return try JSONDecoder().decode(AgentRoomEvent.self, from: Data(json.utf8))
    }
}
