import Foundation

extension ThreadPlanPauseReason {
    public var label: String {
        switch self {
        case .turnEnded: "The turn ended before the plan finished"
        case .turnFailed: "The turn failed"
        case .turnCancelled: "The turn was cancelled"
        case .backendRestarted: "The backend restarted"
        default: ThreadPlanOpenValueLabel.label(for: rawValue)
        }
    }
}
