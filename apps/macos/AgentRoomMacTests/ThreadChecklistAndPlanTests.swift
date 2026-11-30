import XCTest
@testable import AgentRoomMac

@MainActor
final class ThreadChecklistAndPlanTests: XCTestCase {
    func testChecklistFollowsItsTurnsLastMessageAndARunningTurnGoesLast() {
        let messages = [
            message("u1", turn: "turn-1"), message("a1", turn: "turn-1"),
            message("u2", turn: "turn-2")
        ]
        let rows = ThreadTranscriptRow.rows(
            messages: messages,
            checklists: [checklist("turn-2"), checklist("turn-1"), checklist("turn-3")]
        )
        XCTAssertEqual(rows.map(\.id), ["u1", "a1", "checklist-turn-1", "u2", "checklist-turn-2", "checklist-turn-3"])
    }

    func testPlanStoreRereadsOnlyWhenSomethingSaysThePlanChanged() async {
        let store = SelectedThreadPlanStore()
        var reads = 0
        var revision = 1
        let read: SelectedThreadPlanStore.Read = { _ in
            reads += 1
            return AgentSessionPlanResponse(schemaVersion: 1, plan: self.plan(revision: revision))
        }
        let idle = session(id: "s", running: false)

        await store.sync(session: idle, events: [], forceRead: false, read: read)
        XCTAssertEqual(reads, 1, "A new selection reads.")
        XCTAssertEqual(store.state?.plan?.revision, 1)

        await store.sync(session: idle, events: [planChanged(revision: 1)], forceRead: false, read: read)
        XCTAssertEqual(reads, 1, "The revision shown needs no reread.")

        revision = 2
        await store.sync(session: idle, events: [planChanged(revision: 2)], forceRead: false, read: read)
        XCTAssertEqual(reads, 2, "A newer revision rereads.")
        XCTAssertEqual(store.state?.plan?.revision, 2)

        await store.sync(session: idle, events: [], forceRead: true, read: read)
        XCTAssertEqual(reads, 3, "A reconnect rereads.")

        await store.sync(session: session(id: "s", running: true), events: [], forceRead: false, read: read)
        XCTAssertEqual(reads, 3)
        await store.sync(session: idle, events: [], forceRead: false, read: read)
        XCTAssertEqual(reads, 4, "A settled turn rereads.")

        await store.sync(session: nil, events: [], forceRead: false, read: read)
        XCTAssertNil(store.state)
    }

    func testPlanStoreKeepsFailuresApartFromAnAbsentPlanAndRetriesA503() async {
        let store = SelectedThreadPlanStore()
        var outcome: Error? = AgentSessionPlanReadError.unavailable("recovering")
        var reads = 0
        let read: SelectedThreadPlanStore.Read = { _ in
            reads += 1
            if let outcome { throw outcome }
            return AgentSessionPlanResponse(schemaVersion: 1, plan: nil)
        }
        let idle = session(id: "s", running: false)
        await store.sync(session: idle, events: [], forceRead: false, read: read)
        XCTAssertEqual(store.state, .unavailable("recovering"))
        outcome = nil
        await store.sync(session: idle, events: [], forceRead: false, read: read)
        XCTAssertEqual(reads, 2, "A 503 rereads on the next poll.")
        XCTAssertEqual(store.state, ThreadPlanLoadState.none)

        outcome = AgentSessionPlanReadError.unsupportedBackend
        await store.sync(session: session(id: "other", running: false), events: [], forceRead: false, read: read)
        XCTAssertEqual(store.state, .unsupportedBackend)
    }

    func testSelectionImmediatelyHidesAnotherThreadsPlan() async {
        let store = BackendThreadMirrorStore()
        let client = ThreadMirrorFixtureURLProtocol.apiClient(scenario: "family")
        await store.refresh(using: client)
        XCTAssertEqual(store.selectedPlanState, ThreadPlanLoadState.none)
        store.selectedSessionID = "parent"
        XCTAssertNil(store.selectedPlanState)
        await store.refreshSelectedThread(using: client)
        XCTAssertEqual(store.selectedPlanState, ThreadPlanLoadState.none)
    }

    func testMessagesAppearWhileTheChecklistReadIsPending() async throws {
        let store = BackendThreadMirrorStore()
        let client = ThreadMirrorFixtureURLProtocol.apiClient(scenario: "held-checklist")
        let gate = ThreadMirrorFixtureURLProtocol.holdNext("/api/agent-sessions/one/checklists", scenario: "held-checklist")
        defer { gate.release() }
        let poll = Task { await store.refresh(using: client) }

        try await waitForTranscript { store.messagesBySessionID["one"]?.first?.id == "m1" }
        XCTAssertNil(store.checklistsBySessionID["one"])
        gate.release()
        await poll.value
        XCTAssertEqual(store.selectedTranscriptRows.map(\.id), ["m1", "checklist-turn-1"])
    }

    func testLateMessagesCannotClearAnotherSelectionsError() async throws {
        let store = BackendThreadMirrorStore()
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "family"))
        store.selectedSessionID = "parent"
        let gate = ThreadMirrorFixtureURLProtocol.holdNext("/api/agent-sessions/parent/messages", scenario: "held-messages")
        defer { gate.release() }
        let parentRead = Task {
            await store.refreshSelectedThread(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "held-messages"))
        }
        try await waitForTranscript { store.checklistsBySessionID["parent"]?.first?.turnId == "turn-1" }
        XCTAssertNil(store.messagesBySessionID["parent"])

        store.selectedSessionID = "other"
        await store.refreshSelectedThread(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "failure"))
        let error = try XCTUnwrap(store.lastError)
        gate.release()
        await parentRead.value
        XCTAssertEqual(store.lastError, error)
        XCTAssertNil(store.messagesBySessionID["parent"])
    }

    func testReturningToASelectionDiscardsItsPreviousRead() async throws {
        let store = BackendThreadMirrorStore()
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "family"))
        store.selectedSessionID = "parent"
        let gate = ThreadMirrorFixtureURLProtocol.holdNext("/api/agent-sessions/parent/messages", scenario: "first-selection")
        defer { gate.release() }
        let first = Task {
            await store.refreshSelectedThread(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "first-selection"))
        }
        try await waitForTranscript { store.checklistsBySessionID["parent"] != nil }
        store.selectedSessionID = "other"
        store.selectedSessionID = "parent"
        await store.refreshSelectedThread(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "failure"))
        let error = try XCTUnwrap(store.lastError)
        gate.release()
        await first.value
        XCTAssertEqual(store.lastError, error)
        XCTAssertNil(store.messagesBySessionID["parent"])
    }

    private func waitForTranscript(_ condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while !condition() {
            guard ContinuousClock.now < deadline else {
                XCTFail("The independent transcript read did not publish while the other request was held.")
                return
            }
            try await Task.sleep(for: .milliseconds(10))
        }
    }

    func testIdlePollRetriesFailedChecklistRead() async {
        let store = BackendThreadMirrorStore()
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "checklist-failure"))
        XCTAssertEqual(store.selectedTranscriptRows.map(\.id), ["m1"])
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "initial"))
        XCTAssertEqual(store.selectedTranscriptRows.map(\.id), ["m1", "checklist-turn-1"])
    }

    func testResumingPollingReadsThePlanWhenRecentEventsAndSessionAreUnchanged() async throws {
        let store = BackendThreadMirrorStore()
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "initial"))
        XCTAssertEqual(store.selectedPlanState, ThreadPlanLoadState.none)

        let client = ThreadMirrorFixtureURLProtocol.apiClient(scenario: "resumed")
        let polling = Task { await store.runPolling { client } }
        defer { polling.cancel() }
        let deadline = ContinuousClock.now + .seconds(2)
        while store.selectedPlanState?.plan == nil && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(store.selectedPlanState?.plan?.id, "replacement")
    }

    func testPlanRefreshAfterAWholeTurnBetweenPolls() async {
        let store = SelectedThreadPlanStore()
        var idle = session(id: "s", running: false)
        var reads = 0
        let read: SelectedThreadPlanStore.Read = { _ in
            reads += 1
            return AgentSessionPlanResponse(schemaVersion: 1, plan: self.plan(revision: reads))
        }
        await store.sync(session: idle, events: [], forceRead: false, read: read)
        idle.turnCount += 1
        await store.sync(session: idle, events: [], forceRead: false, read: read)
        XCTAssertEqual(store.state?.plan?.revision, 2)
    }

    func testMirrorReadsChecklistsBesideTheTranscriptAndThePlan() async {
        let store = BackendThreadMirrorStore()
        await store.refresh(using: ThreadMirrorFixtureURLProtocol.apiClient(scenario: "initial"))
        XCTAssertNil(store.lastError)
        XCTAssertEqual(store.selectedTranscriptRows.map(\.id), ["m1", "checklist-turn-1"])
        guard case .checklist(let checklist) = store.selectedTranscriptRows.last else {
            return XCTFail("Expected the checklist after its turn's message")
        }
        XCTAssertEqual(checklist.items.map(\.status), [.completed, .pending])
        XCTAssertEqual(store.selectedPlanState, ThreadPlanLoadState.none)
    }

    // MARK: - Fixtures

    private func message(_ id: String, turn: String) -> AgentSessionMessage {
        AgentSessionMessage(id: id, sessionId: "s", turnId: turn, role: "user", content: id, status: "sent", at: "2026-10-01T00:00:00Z")
    }

    private func checklist(_ turnId: String) -> TurnChecklist {
        TurnChecklist(turnId: turnId, items: [TurnChecklistItem(text: "x", status: .pending)])
    }

    private func plan(revision: Int) -> ThreadPlan {
        ThreadPlan(
            id: "plan-a", revision: revision, objective: "o", completionCriteria: "c", steps: [], status: .running,
            createdAt: "t", updatedAt: "t"
        )
    }

    private func planChanged(revision: Int) -> AgentRoomEvent {
        AgentRoomEvent(id: "e\(revision)", type: "agent_plan_changed", at: "t", payload: .object([
            "schemaVersion": .number(1), "sessionId": .string("s"), "planId": .string("plan-a"), "revision": .number(Double(revision))
        ]))
    }

    private func session(id: String, running: Bool) -> AgentSession {
        let json = """
        {"id":"\(id)","workspaceId":"w","workspacePath":"/tmp/fixture","runnerKind":"codex","status":"\(running ? "running" : "idle")",\
        \(running ? #""activeTurnId":"turn-1","# : "")"turnCount":1,"createdAt":"2026-10-01T00:00:00Z","updatedAt":"2026-10-01T00:00:00Z"}
        """
        // A fixture literal; a decode failure is a broken test, not a runtime path.
        return try! JSONDecoder().decode(AgentSession.self, from: Data(json.utf8))
    }
}
