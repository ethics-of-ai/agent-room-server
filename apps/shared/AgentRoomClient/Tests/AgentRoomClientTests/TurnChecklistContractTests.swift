import Foundation
import XCTest
@testable import AgentRoomClient

final class TurnChecklistContractTests: XCTestCase {
    // apps/backend/test/turnChecklistSwiftContract.test.ts validates the fixture
    // between these markers against the backend's stored-checklist schema.
    // BEGIN CHECKLIST READ FIXTURE
    private static let checklistReadFixture = """
    {"checklists":[{"turnId":"agent-turn-a","explanation":"Ship the 🚀 importer","items":[{"text":"Parse 👩‍👩‍👧 names","status":"completed"},{"text":"Wire the route","status":"in_progress"},{"text":"Write docs","status":"pending"}],"truncated":true,"updatedAt":"2026-11-22T20:28:48.087Z"},{"turnId":"agent-turn-b","explanation":null,"items":[],"truncated":false,"updatedAt":"2026-11-22T20:30:00.000Z"}]}
    """
    // END CHECKLIST READ FIXTURE

    func testDecodesStoredChecklistsWithEmojiAndTruncation() throws {
        let response = try JSONDecoder().decode(AgentSessionChecklistsResponse.self, from: Data(Self.checklistReadFixture.utf8))
        XCTAssertEqual(response.checklists.map(\.turnId), ["agent-turn-a", "agent-turn-b"])
        let first = response.checklists[0]
        XCTAssertTrue(first.truncated)
        XCTAssertEqual(first.items.map(\.status), [.completed, .inProgress, .pending])
        XCTAssertEqual(first.completedCount, 1)
        XCTAssertEqual(first.currentItemIndex, 1)
        // The backend bounds text in UTF-16 code units, as JavaScript counts.
        XCTAssertEqual(first.items[0].text.utf16.count, 20)
        XCTAssertEqual(first.explanation, "Ship the 🚀 importer")
        XCTAssertNil(response.checklists[1].explanation)
        XCTAssertEqual(response.checklists[1].updatedAt, "2026-11-22T20:30:00.000Z")
        let reencoded = try JSONDecoder().decode(AgentSessionChecklistsResponse.self, from: JSONEncoder().encode(response))
        XCTAssertEqual(reencoded, response)
    }

    func testUnknownStatusDecodesAsOtherAndReadsAsNotDone() throws {
        let item = try JSONDecoder().decode(TurnChecklistItem.self, from: Data(#"{"text":"x","status":"blocked"}"#.utf8))
        XCTAssertEqual(item.status, .other("blocked"))
        XCTAssertFalse(item.status.isDone)
        XCTAssertEqual(String(data: try JSONEncoder().encode(item.status), encoding: .utf8), #""blocked""#)
    }

    func testLiveEventDecodesIntoTheSameType() throws {
        let json = """
        {"type":"coding_plan_updated","version":1,"sessionId":"s","turnId":"agent-turn-a","runnerKind":"codex","explanation":"Why","plan":[{"step":"Read","status":"completed"},{"step":"Write","status":"in_progress"}]}
        """
        let payload = try JSONDecoder().decode(CodingAgentEventPayload.self, from: Data(json.utf8))
        let checklist = try XCTUnwrap(TurnChecklist(livePayload: payload))
        XCTAssertEqual(checklist, TurnChecklist(
            turnId: "agent-turn-a",
            explanation: "Why",
            items: [TurnChecklistItem(text: "Read", status: .completed), TurnChecklistItem(text: "Write", status: .inProgress)]
        ))
        XCTAssertFalse(checklist.truncated)
        var other = payload
        other.type = .turnStarted
        XCTAssertNil(TurnChecklist(livePayload: other))
        other = payload
        other.turnId = nil
        XCTAssertNil(TurnChecklist(livePayload: other))
    }

    func testReadUsesAuthenticatedSessionRoute() async throws {
        ContractStubURLProtocol.respond(status: 200, body: Self.checklistReadFixture)
        let checklists = try await ContractStubURLProtocol.makeClient().fetchAgentSessionChecklists(sessionId: "agent-session-1")
        let request = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(request.url?.path, "/base/api/agent-sessions/agent-session-1/checklists")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-token")
        XCTAssertEqual(checklists.count, 2)
    }

    func testOlderBackendRouteMissReadsAsNoChecklists() async throws {
        ContractStubURLProtocol.respond(status: 404, body: """
        {"message":"Route GET:/api/agent-sessions/agent-session-1/checklists not found","error":"Not Found","statusCode":404}
        """)
        let checklists = try await ContractStubURLProtocol.makeClient().fetchAgentSessionChecklists(sessionId: "agent-session-1")
        XCTAssertEqual(checklists, [])
    }

    func testUnknownSessionAndRejectedTokenThrow() async throws {
        ContractStubURLProtocol.respond(status: 404, body: #"{"error":"Agent session was not found"}"#)
        do {
            _ = try await ContractStubURLProtocol.makeClient().fetchAgentSessionChecklists(sessionId: "agent-session-1")
            XCTFail("An unknown session must throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .server("Agent session was not found"))
        }
        ContractStubURLProtocol.respond(status: 401, body: #"{"error":"Unauthorized"}"#)
        do {
            _ = try await ContractStubURLProtocol.makeClient().fetchAgentSessionChecklists(sessionId: "agent-session-1")
            XCTFail("A 401 must throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .unauthorized)
        }
    }
}
