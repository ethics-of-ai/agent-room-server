import SwiftUI

/// The Plan tab: the selected thread's plan, read-only. Every failed read has
/// its own state, so a failure never reads as a thread with no plan. A failed
/// read says what the shared `ThreadPlanCardSummary` says for it in visionOS.
struct ThreadPlanTab: View {
    var state: ThreadPlanLoadState?

    var body: some View {
        switch state {
        case .some(.loaded(let plan)):
            ThreadPlanDetail(plan: plan)
        case .some(.none):
            ContentUnavailableView(
                "No plan",
                systemImage: "list.bullet.clipboard",
                description: Text("The agent keeps a thread plan only when asked for one. Each turn's own checklist is in Transcript.")
            )
        case .some(.loading), nil:
            ProgressView("Loading plan")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .some(let problem):
            if let summary = ThreadPlanCardSummary(state: problem) {
                ContentUnavailableView(
                    summary.title,
                    systemImage: summary.systemImage,
                    description: Text(summary.detail ?? "")
                )
            }
        }
    }
}
