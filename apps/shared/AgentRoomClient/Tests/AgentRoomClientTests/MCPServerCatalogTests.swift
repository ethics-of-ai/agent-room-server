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

    func testDecodesRunnerMCPServersAvailableUnsupportedUnavailableAndFutureTokens() throws {
        let availableJSON = """
        {
          "schemaVersion": 1,
          "runnerKind": "claude_code",
          "scope": "user_and_hosted",
          "inspection": "available",
          "inspectedAt": "2026-12-06T13:45:00.000Z",
          "servers": [
            {
              "id": "claude_code:claude.ai optima-agents",
              "name": "claude.ai optima-agents",
              "origin": "claudeai",
              "status": "connected",
              "summary": "Connected via Claude Code (claude.ai connector).",
              "deliverySummary": "Server version 1.2.0.",
              "runnerKinds": ["claude_code"],
              "groups": [
                {
                  "id": "tools",
                  "title": "Tools",
                  "summary": "Tools reported by this MCP server.",
                  "enabled": true,
                  "runnerKinds": ["claude_code"],
                  "tools": [
                    {
                      "id": "claude_code:claude.ai optima-agents:show_usage_dashboard",
                      "name": "show_usage_dashboard",
                      "summary": "Show the Optima usage dashboard.",
                      "readOnly": true
                    }
                  ]
                }
              ]
            }
          ]
        }
        """

        let available = try JSONDecoder().decode(RunnerMCPServersResponse.self, from: Data(availableJSON.utf8))
        XCTAssertTrue(available.isAvailable)
        XCTAssertFalse(available.isUnsupported)
        XCTAssertFalse(available.isUnavailable)
        XCTAssertEqual(available.runnerKind, "claude_code")
        XCTAssertEqual(available.scope, "user_and_hosted")
        XCTAssertEqual(available.inspectedAt, "2026-12-06T13:45:00.000Z")
        XCTAssertNil(available.message)
        XCTAssertNil(available.suggestedCommand)
        XCTAssertEqual(available.servers.count, 1)
        XCTAssertEqual(available.servers.first?.origin, "claudeai")
        XCTAssertEqual(available.servers.first?.toolCount, 1)

        let signedOutJSON = """
        {
          "schemaVersion": 1,
          "runnerKind": "claude_code",
          "scope": "user_and_hosted",
          "inspection": "available",
          "message": "Claude Code is not signed in.",
          "suggestedCommand": "claude auth login",
          "inspectedAt": "2026-12-07T21:20:00.000Z",
          "servers": []
        }
        """
        let signedOut = try JSONDecoder().decode(RunnerMCPServersResponse.self, from: Data(signedOutJSON.utf8))
        XCTAssertTrue(signedOut.isAvailable)
        XCTAssertEqual(signedOut.message, "Claude Code is not signed in.")
        XCTAssertEqual(signedOut.suggestedCommand, "claude auth login")

        let unsupportedJSON = """
        {
          "schemaVersion": 1,
          "runnerKind": "cursor",
          "scope": "user_and_hosted",
          "inspection": "unsupported",
          "message": "This runner does not expose a live MCP server inspection API.",
          "servers": []
        }
        """
        let unsupported = try JSONDecoder().decode(RunnerMCPServersResponse.self, from: Data(unsupportedJSON.utf8))
        XCTAssertTrue(unsupported.isUnsupported)
        XCTAssertFalse(unsupported.isAvailable)
        XCTAssertNil(unsupported.inspectedAt)
        XCTAssertEqual(unsupported.servers, [])

        let unavailableJSON = """
        {
          "schemaVersion": 1,
          "runnerKind": "codex",
          "scope": "user_and_hosted",
          "inspection": "unavailable",
          "message": "Timed out reading MCP servers from Codex app-server.",
          "inspectedAt": "2026-12-06T13:45:00.000Z",
          "servers": []
        }
        """
        let unavailable = try JSONDecoder().decode(RunnerMCPServersResponse.self, from: Data(unavailableJSON.utf8))
        XCTAssertTrue(unavailable.isUnavailable)
        XCTAssertEqual(unavailable.message, "Timed out reading MCP servers from Codex app-server.")

        let futureJSON = """
        {
          "schemaVersion": 2,
          "runnerKind": "acp_future",
          "scope": "org_and_hosted",
          "inspection": "partial_future_state",
          "servers": [
            {
              "id": "acp_future:docs",
              "name": "Docs",
              "origin": "future_origin",
              "status": "rate_limited",
              "summary": "Rate limited.",
              "runnerKinds": ["acp_future"],
              "groups": []
            }
          ]
        }
        """
        let future = try JSONDecoder().decode(RunnerMCPServersResponse.self, from: Data(futureJSON.utf8))
        XCTAssertEqual(future.scope, "org_and_hosted")
        XCTAssertEqual(future.inspection, "partial_future_state")
        XCTAssertFalse(future.isAvailable)
        XCTAssertFalse(future.isUnsupported)
        XCTAssertFalse(future.isUnavailable)
        XCTAssertEqual(future.servers.first?.origin, "future_origin")
        XCTAssertEqual(future.servers.first?.status, "rate_limited")
    }

    func testFetchRunnerMCPServersBuildsRouteAndQueryAndHandlesAuthAndRouteMiss() async throws {
        let body = """
        {
          "schemaVersion": 1,
          "runnerKind": "claude_code",
          "scope": "user_and_hosted",
          "inspection": "available",
          "servers": []
        }
        """
        ContractStubURLProtocol.respond(status: 200, body: body)
        let response = try await ContractStubURLProtocol.makeClient().fetchRunnerMCPServers(runnerKind: "claude_code")
        let initialRequest = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(initialRequest.url?.path, "/base/api/runners/claude_code/mcp-servers")
        XCTAssertNil(initialRequest.url?.query)
        XCTAssertEqual(initialRequest.httpMethod, "GET")
        XCTAssertEqual(response?.isAvailable, true)

        ContractStubURLProtocol.respond(status: 200, body: body)
        _ = try await ContractStubURLProtocol.makeClient().fetchRunnerMCPServers(
            runnerKind: "codex",
            refresh: true
        )
        let refreshRequest = try XCTUnwrap(ContractStubURLProtocol.request)
        XCTAssertEqual(refreshRequest.url?.path, "/base/api/runners/codex/mcp-servers")
        XCTAssertEqual(refreshRequest.url?.query, "refresh=true")

        ContractStubURLProtocol.respond(status: 404, body: """
        {"message":"Route GET:/api/runners/claude_code/mcp-servers not found","error":"Not Found","statusCode":404}
        """)
        let routeMiss = try await ContractStubURLProtocol.makeClient().fetchRunnerMCPServers(runnerKind: "claude_code")
        XCTAssertNil(routeMiss)

        ContractStubURLProtocol.respond(status: 401, body: #"{"error":"Unauthorized"}"#)
        do {
            _ = try await ContractStubURLProtocol.makeClient().fetchRunnerMCPServers(runnerKind: "claude_code")
            XCTFail("Expected unauthorized error to throw")
        } catch let error as APIClientError {
            XCTAssertEqual(error, .unauthorized)
        }
    }
}
