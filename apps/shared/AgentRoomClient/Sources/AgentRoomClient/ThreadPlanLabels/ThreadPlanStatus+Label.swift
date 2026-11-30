import Foundation

/// The words and symbol both apps show for a plan status. The tint is each
/// app's own, since this package has no SwiftUI.
extension ThreadPlanStatus {
    public var label: String {
        switch self {
        case .draft: "Draft"
        case .running: "In progress"
        case .blocked: "Blocked"
        case .paused: "Paused"
        case .completed: "Completed"
        case .cancelled: "Cancelled"
        default: ThreadPlanOpenValueLabel.label(for: rawValue)
        }
    }

    public var systemImage: String {
        switch self {
        case .draft: "pencil.circle"
        case .running: "play.circle.fill"
        case .blocked: "exclamationmark.octagon.fill"
        case .paused: "pause.circle.fill"
        case .completed: "checkmark.circle.fill"
        case .cancelled: "xmark.circle.fill"
        default: "questionmark.circle"
        }
    }
}
