import Foundation
import XCTest
@testable import AgentRoomClient

/// The checklist words and transcript placement both apps share.
final class TurnChecklistSummaryTests: XCTestCase {
    func testProgressSaysWhatWasLeftUndoneOnlyOnceSettled() {
        let list = checklist("turn-1", statuses: [.completed, .completed, .inProgress, .pending, .completed])
        XCTAssertEqual(TurnChecklistSummary.progress(for: list, isRunning: true), "3 of 5 done")
        XCTAssertEqual(TurnChecklistSummary.progress(for: list, isRunning: false), "3 of 5 done, 2 left undone")
        XCTAssertEqual(TurnChecklistSummary.compactProgress(for: list), "3 of 5")
        let done = checklist("turn-2", statuses: [.completed])
        XCTAssertEqual(TurnChecklistSummary.progress(for: done, isRunning: false), "1 of 1 done")
    }

    func testStatusWordsForVoiceOver() {
        XCTAssertEqual(TurnChecklistSummary.statusLabel(.completed, isRunning: true), "Done")
        XCTAssertEqual(TurnChecklistSummary.statusLabel(.inProgress, isRunning: true), "In progress")
        XCTAssertEqual(TurnChecklistSummary.statusLabel(.pending, isRunning: true), "Not started")
        XCTAssertEqual(TurnChecklistSummary.statusLabel(.pending, isRunning: false), "Left undone")
        XCTAssertEqual(TurnChecklistSummary.statusLabel(.other("on_hold"), isRunning: false), "on hold")
        let item = TurnChecklistItem(text: "Wire the route", status: .inProgress)
        XCTAssertEqual(TurnChecklistSummary.itemLabel(item, isRunning: true), "In progress: Wire the route")
        XCTAssertEqual(TurnChecklistSummary.itemLabel(item, isRunning: false), "Not finished: Wire the route")
        XCTAssertEqual(TurnChecklistSummary.planStepLabel("Wire the route"), "Plan step: Wire the route")
    }

    func testCurrentItemIsTheFirstInProgress() {
        XCTAssertEqual(checklist("turn-1", statuses: [.completed, .inProgress, .inProgress]).currentItemIndex, 1)
        XCTAssertNil(checklist("turn-1", statuses: [.completed, .pending]).currentItemIndex)
    }

    func testPlanStepLabelOnlyForTheTurnExecutingThePlan() {
        let presentation = ThreadTurnChecklists(
            checklists: [checklist("turn-1"), checklist("turn-2")],
            runningTurnId: "turn-2",
            planStepTurnId: "turn-2",
            planStepLabel: "Wire the route"
        )
        XCTAssertNil(presentation.planStep(for: checklist("turn-1")))
        XCTAssertEqual(presentation.planStep(for: checklist("turn-2")), "Wire the route")
        XCTAssertTrue(presentation.isRunning(checklist("turn-2")))
        XCTAssertFalse(presentation.isRunning(checklist("turn-1")))
    }

    func testPlanStepComesFromThePlansFirstUnresolvedStep() {
        let plan = ThreadPlan(
            id: "plan-a", revision: 1, objective: "o", completionCriteria: "c",
            steps: [
                ThreadPlanStep(id: "s1", description: "Parse the manifest", status: .completed),
                ThreadPlanStep(id: "s2", description: "Wire the route", status: .inProgress)
            ],
            status: .running, createdAt: "t", updatedAt: "t", executionTurnId: "turn-2"
        )
        let presentation = ThreadTurnChecklists(checklists: [checklist("turn-2")], runningTurnId: "turn-2", plan: plan)
        XCTAssertEqual(presentation.planStep(for: checklist("turn-2")), "Wire the route")
        let noPlan = ThreadTurnChecklists(checklists: [checklist("turn-2")], runningTurnId: "turn-2", plan: nil)
        XCTAssertNil(noPlan.planStep(for: checklist("turn-2")))
    }

    func testAChecklistFollowsItsTurnsLastRowAndATurnWithNoRowGoesLast() {
        let rows = ["u1:turn-1", "a1:turn-1", "note", "u2:turn-2"]
        let placed = TurnChecklist.placing(
            [checklist("turn-2"), checklist("turn-1"), checklist("turn-3")],
            in: rows,
            turnId: { row in row.split(separator: ":").dropFirst().first.map { String($0) } },
            wrap: \.transcriptRowId
        )
        XCTAssertEqual(placed, [
            "u1:turn-1", "a1:turn-1", "checklist-turn-1", "note",
            "u2:turn-2", "checklist-turn-2", "checklist-turn-3"
        ])
        XCTAssertEqual(TurnChecklist.placing([], in: rows, turnId: { _ in nil }, wrap: \.transcriptRowId), rows)
    }

    private func checklist(_ turnId: String, statuses: [TurnChecklistItemStatus] = [.pending]) -> TurnChecklist {
        TurnChecklist(
            turnId: turnId,
            items: statuses.enumerated().map { TurnChecklistItem(text: "Item \($0.offset + 1)", status: $0.element) }
        )
    }
}
