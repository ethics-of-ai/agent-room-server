import Foundation

/// The words a turn checklist shows and speaks, the same in both apps.
public enum TurnChecklistSummary {
    /// The collapsed row: "4 of 5 done", and on a settled turn with open items
    /// how many were left undone.
    public static func progress(for checklist: TurnChecklist, isRunning: Bool) -> String {
        let done = checklist.completedCount
        let total = checklist.items.count
        let base = "\(done) of \(total) done"
        let open = total - done
        guard !isRunning, open > 0 else { return base }
        return "\(base), \(open) left undone"
    }

    /// "3 of 6", where a surface has no room for the whole progress line.
    public static func compactProgress(for checklist: TurnChecklist) -> String {
        "\(checklist.completedCount) of \(checklist.items.count)"
    }

    /// The header line naming the thread plan step a turn works.
    public static func planStepLabel(_ planStep: String) -> String {
        "Plan step: \(planStep)"
    }

    public static let truncationNote = "More items were not shown."

    /// What VoiceOver reads for one item: its status, then its text.
    public static func itemLabel(_ item: TurnChecklistItem, isRunning: Bool) -> String {
        "\(statusLabel(item.status, isRunning: isRunning)): \(item.text)"
    }

    /// The status word VoiceOver reads before each item.
    public static func statusLabel(_ status: TurnChecklistItemStatus, isRunning: Bool) -> String {
        switch status {
        case .completed: "Done"
        case .inProgress: isRunning ? "In progress" : "Not finished"
        case .pending: isRunning ? "Not started" : "Left undone"
        case .other(let value): value.replacing("_", with: " ")
        }
    }

    public static func systemImage(_ status: TurnChecklistItemStatus) -> String {
        switch status {
        case .completed: "checkmark.circle.fill"
        case .inProgress: "circle.dotted.circle"
        case .pending, .other: "circle"
        }
    }
}
