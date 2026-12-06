import Foundation
import XCTest
@testable import AgentRoomClient

final class MCPServerCatalogTests: XCTestCase {
    private static let fullPayloadFixture = """
    {
      "schemaVersion": 1,
      "servers": [
        {
          "id": "agentroom",
          "name": "AgentRoom",
          "origin": "built_in",
          "summary": "Built-in AgentRoom tools for plans, sketches, child threads, suggestions, and questions.",
          "deliverySummary": "Served over an in-process MCP server on Claude Code and native tool channels on other supporting runners.",
          "runnerKinds": ["codex", "claude_code", "deepseek", "cursor"],
          "groups": [
            {
              "id": "plans",
              "title": "Thread Plans",
              "summary": "Create, revise, run, and finish one durable multi-turn plan per thread.",
              "enabled": true,
              "runnerKinds": ["codex", "claude_code", "deepseek", "cursor"],
              "tools": [
                {
                  "id": "plans.create",
                  "name": "create_plan",
                  "summary": "Create a draft thread plan with an objective, completion criteria, and ordered steps.",
                  "readOnly": false
                },
                {
                  "id": "plans.get",
                  "name": "get_plan",
                  "summary": "Read this thread's current plan without changing it.",
                  "readOnly": true
                }
              ]
            },
            {
              "id": "suggestions",
              "title": "Turn Suggestions",
              "summary": "Offer one next-step card or composer draft when a turn finishes.",
              "enabled": false,
              "disabledReason": "Turned off in Features (Turn suggestions).",
              "scopeNote": "Parent threads only.",
              "runnerKinds": ["codex", "claude_code", "deepseek", "cursor"],
              "tools": [
                {
                  "id": "suggestions.next_step",
                  "name": "suggest_next_step",
                  "summary": "Offer a short follow-up question with quick-reply buttons or a composer draft when a turn finishes.",
                  "readOnly": false
                }
              ]
            }
          ]
        }
      ]
    }
    """

    func testDecodesFullPayloadAndComputesToolCounts() throws {
        let response = try JSONDecoder().decode(
            MCPServerCatalogResponse.self,
            from: Data(Self.fullPayloadFixture.utf8)
        )

        XCTAssertEqual(response.schemaVersion, 1)
        XCTAssertEqual(response.servers.count, 1)

        let server = try XCTUnwrap(response.servers.first)
        XCTAssertEqual(server.id, "agentroom")
        XCTAssertEqual(server.name, "AgentRoom")
        XCTAssertEqual(server.origin, MCPServerDescriptor.builtInOrigin)
        XCTAssertTrue(server.isBuiltIn)
        XCTAssertNil(server.status)
        XCTAssertEqual(server.runnerKinds, ["codex", "claude_code", "deepseek", "cursor"])
        XCTAssertEqual(server.toolCount, 3)
        XCTAssertEqual(server.activeToolCount, 2)

        let plans = try XCTUnwrap(server.groups.first)
        XCTAssertNil(plans.disabledReason)
        XCTAssertNil(plans.scopeNote)
        XCTAssertEqual(plans.tools.map(\.readOnly), [false, true])

        let suggestions = try XCTUnwrap(server.groups.last)
        XCTAssertFalse(suggestions.enabled)
        XCTAssertEqual(suggestions.disabledReason, "Turned off in Features (Turn suggestions).")
        XCTAssertEqual(suggestions.scopeNote, "Parent threads only.")

        let reencoded = try JSONDecoder().decode(
            MCPServerCatalogResponse.self,
            from: JSONEncoder().encode(response)
        )
        XCTAssertEqual(reencoded, response)
    }

    func testDecodesMinimalPayloadAndUnknownFutureVocabularies() throws {
        let futureJSON = """
        {
          "schemaVersion": 2,
          "futureTopLevelField": true,
          "servers": [
            {
              "id": "claude-ai-github",
              "name": "GitHub",
              "origin": "runner_connector",
              "status": "needs_auth",
              "summary": "Hosted GitHub connector.",
              "runnerKinds": ["claude_code", "acp_future_runner"],
              "groups": [
                {
                  "id": "issues",
                  "title": "Issues",
                  "summary": "Read and update repository issues.",
                  "enabled": true,
                  "runnerKinds": ["acp_future_runner"],
                  "tools": [
                    {
                      "id": "github.list_issues",
                      "name": "list_issues",
                      "summary": "List issues in a repository.",
                      "readOnly": true,
                      "extraFutureFlag": "ignored"
                    }
                  ]
                }
              ]
            }
          ]
        }
        """

        let response = try JSONDecoder().decode(
            MCPServerCatalogResponse.self,
            from: Data(futureJSON.utf8)
        )

        XCTAssertEqual(response.schemaVersion, 2)
        let server = try XCTUnwrap(response.servers.first)
        XCTAssertEqual(server.origin, "runner_connector")
        XCTAssertFalse(server.isBuiltIn)
        XCTAssertEqual(server.status, "needs_auth")
        XCTAssertNil(server.deliverySummary)
        XCTAssertEqual(server.runnerKinds, ["claude_code", "acp_future_runner"])
        XCTAssertEqual(server.toolCount, 1)
        XCTAssertEqual(server.activeToolCount, 1)
    }

    func testFetchMCPServersHitsCatalogRoute() async throws {
        ContractStubURLProtocol.respond(status: 200, body: Self.fullPayloadFixture)
        let response = try await ContractStubURLProtocol.makeClient().fetchMCPServers()
        let request = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(request.url?.path, "/base/api/mcp-servers")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(response?.servers.first?.toolCount, 3)
        XCTAssertEqual(response?.servers.first?.activeToolCount, 2)
    }

    func testFetchMCPServersReturnsNilOnOlderBackendRouteMiss() async throws {
        ContractStubURLProtocol.respond(status: 404, body: """
        {"message":"Route GET:/api/mcp-servers not found","error":"Not Found","statusCode":404}
        """)
        let response = try await ContractStubURLProtocol.makeClient().fetchMCPServers()
        XCTAssertNil(response)
    }

    func testFetchMCPServersThrowsOnServerError() async throws {
        ContractStubURLProtocol.respond(status: 500, body: #"{"error":"Catalog unavailable"}"#)
        do {
            _ = try await ContractStubURLProtocol.makeClient().fetchMCPServers()
            XCTFail("Expected server error to throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .server("Catalog unavailable"))
        }
    }
}
