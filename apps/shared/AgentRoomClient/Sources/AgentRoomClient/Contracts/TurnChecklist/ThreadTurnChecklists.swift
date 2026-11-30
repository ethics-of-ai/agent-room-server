import Foundation

/// What a transcript needs to draw one thread's turn checklists.
public struct ThreadTurnChecklists: Hashable, Sendable {
    /// The thread's checklists, in transcript order: turns as their messages
    /// first appear, then a running turn with no message yet.
    public var checklists: [TurnChecklist]
    /// The turn still running, whose checklist stays expanded.
    public var runningTurnId: String?
    /// The thread plan step being worked on, and the turn working it. Read from
    /// the plan for this one label; the checklist writes nothing there.
    public var planStepTurnId: String?
    public var planStepLabel: String?

    public init(
        checklists: [TurnChecklist],
        runningTurnId: String? = nil,
        planStepTurnId: String? = nil,
        planStepLabel: String? = nil
    ) {
        self.checklists = checklists
        self.runningTurnId = runningTurnId
        self.planStepTurnId = planStepTurnId
        self.planStepLabel = planStepLabel
    }

    /// The plan step label comes from `plan`'s first unresolved step, for the
    /// turn executing the plan.
    public init(checklists: [TurnChecklist], runningTurnId: String?, plan: ThreadPlan?) {
        self.init(
            checklists: checklists,
            runningTurnId: runningTurnId,
            planStepTurnId: plan?.executionTurnId,
            planStepLabel: plan?.currentStep?.description
        )
    }

    public func isRunning(_ checklist: TurnChecklist) -> Bool {
        checklist.turnId == runningTurnId
    }

    public func planStep(for checklist: TurnChecklist) -> String? {
        checklist.turnId == planStepTurnId ? planStepLabel : nil
    }
}
