import Foundation
import XCTest
@testable import AgentRoomClient

final class ThreadPlanLoadStateTests: XCTestCase {
    private func plan(id: String, revision: Int) -> ThreadPlan {
        ThreadPlan(
            id: id, revision: revision, objective: "o", completionCriteria: "c", steps: [], status: .running,
            createdAt: "t", updatedAt: "t", lastModifiedTurnId: nil, executionTurnId: nil,
            pauseReason: nil, resumeNote: nil, summary: nil
        )
    }

    private func change(planId: String, revision: Int) -> AgentPlanChangedEvent {
        AgentPlanChangedEvent(schemaVersion: 1, sessionId: "s", planId: planId, revision: revision)
    }

    func testRereadsOnlyForAnotherPlanOrANewerRevision() {
        let shown = ThreadPlanLoadState.loaded(plan(id: "plan-a", revision: 3))
        XCTAssertFalse(shown.needsReread(for: change(planId: "plan-a", revision: 3)))
        XCTAssertFalse(shown.needsReread(for: change(planId: "plan-a", revision: 2)))
        XCTAssertTrue(shown.needsReread(for: change(planId: "plan-a", revision: 4)))
        // A replacement plan starts again at revision 1.
        XCTAssertTrue(shown.needsReread(for: change(planId: "plan-b", revision: 1)))
        for state in [ThreadPlanLoadState.loading, .none, .unsupportedBackend, .unavailable("x"), .failed("x")] {
            XCTAssertTrue(state.needsReread(for: change(planId: "plan-a", revision: 1)))
        }
    }

    func testReadOutcomesKeepFailuresApartFromAnAbsentPlan() {
        XCTAssertEqual(ThreadPlanLoadState(response: AgentSessionPlanResponse(schemaVersion: 1, plan: nil)), .none)
        let loaded = plan(id: "plan-a", revision: 1)
        XCTAssertEqual(ThreadPlanLoadState(response: AgentSessionPlanResponse(schemaVersion: 1, plan: loaded)), .loaded(loaded))
        XCTAssertEqual(ThreadPlanLoadState(error: AgentSessionPlanReadError.unsupportedBackend), .unsupportedBackend)
        XCTAssertEqual(ThreadPlanLoadState(error: AgentSessionPlanReadError.unavailable("retry")), .unavailable("retry"))
        XCTAssertEqual(ThreadPlanLoadState(error: ThreadPlanReadFailure(message: "HTTP 500")), .failed("HTTP 500"))
    }
}
