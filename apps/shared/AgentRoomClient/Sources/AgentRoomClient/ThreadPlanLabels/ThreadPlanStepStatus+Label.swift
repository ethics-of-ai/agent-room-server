import Foundation

/// The words and symbol both apps show for a plan step's status. The tint is
/// each app's own, since this package has no SwiftUI.
extension ThreadPlanStepStatus {
    public var label: String {
        switch self {
        case .pending: "Pending"
        case .inProgress: "In progress"
        case .blocked: "Blocked"
        case .completed: "Done"
        case .skipped: "Skipped"
        default: ThreadPlanOpenValueLabel.label(for: rawValue)
        }
    }

    public var systemImage: String {
        switch self {
        case .pending: "circle"
        case .inProgress: "arrow.right.circle.fill"
        case .blocked: "exclamationmark.circle.fill"
        case .completed: "checkmark.circle.fill"
        case .skipped: "arrow.uturn.forward.circle"
        default: "questionmark.circle"
        }
    }
}
