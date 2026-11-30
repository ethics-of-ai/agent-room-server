import Foundation

/// What a plan surface says for a load state, the same in both apps. Nil for
/// a thread with no plan, where the surface is absent. Every failure gets a
/// summary, so a failed read never looks like an absent plan.
public struct ThreadPlanCardSummary: Equatable, Sendable {
    public var title: String
    public var systemImage: String
    /// The progress line, or the reason a plan cannot be shown.
    public var detail: String?
    /// The loaded plan's status, which picks the row's tint.
    public var status: ThreadPlanStatus?
    /// A failure rather than a loaded or loading plan.
    public var isProblem = false
    /// Only a loaded plan has anything to expand.
    public var isExpandable = false
    /// The heading of a surface too narrow for the row: "Step 2 of 5" for a
    /// plan with an unresolved step, the progress line for a loaded plan
    /// without one, and `title` for a plan that is loading or failed to load.
    public var headingTitle: String
    /// The current step's own text, under `headingTitle`.
    public var headingDetail: String?

    public init?(state: ThreadPlanLoadState) {
        switch state {
        case .none:
            return nil
        case .loading:
            self.init(title: "Loading plan", systemImage: "hourglass")
        case .loaded(let plan):
            self.init(title: plan.status.label, systemImage: plan.status.systemImage)
            let progress = Self.progress(of: plan)
            detail = progress
            status = plan.status
            isExpandable = true
            if let stepTitle = Self.currentStepTitle(of: plan) {
                headingTitle = stepTitle
                headingDetail = plan.currentStep?.description
            } else {
                // "No steps yet" or "All 5 steps resolved".
                headingTitle = progress
            }
        case .unsupportedBackend:
            self.init(title: "Plans unavailable", systemImage: "exclamationmark.triangle")
            detail = "This backend predates thread plans."
            isProblem = true
        case .unavailable(let message):
            self.init(title: "Plan unavailable, retrying", systemImage: "arrow.clockwise")
            detail = message
            isProblem = true
        case .failed(let message):
            self.init(title: "Couldn't load the plan", systemImage: "exclamationmark.triangle")
            detail = message
            isProblem = true
        }
    }

    private init(title: String, systemImage: String) {
        self.title = title
        self.systemImage = systemImage
        headingTitle = title
    }

    /// One phrase for VoiceOver, since the row's parts read poorly one by one.
    public var accessibilityLabel: String {
        ["Plan", title, detail].compactMap { $0 }.joined(separator: ", ")
    }

    /// "Step N of M" for the first unresolved step. Nil when every step is
    /// resolved or the plan has none.
    public static func currentStepTitle(of plan: ThreadPlan) -> String? {
        plan.currentStepIndex.map { "Step \($0 + 1) of \(plan.steps.count)" }
    }

    /// "Step N of M · description" for the first unresolved step.
    public static func progress(of plan: ThreadPlan) -> String {
        let count = plan.steps.count
        guard count > 0 else { return "No steps yet" }
        guard let title = currentStepTitle(of: plan), let step = plan.currentStep else {
            return count == 1 ? "The step is resolved" : "All \(count) steps resolved"
        }
        return "\(title) · \(step.description)"
    }
}
