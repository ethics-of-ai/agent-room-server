import SwiftUI

struct ThreadMessageListCard: View {
    var rows: [ThreadTranscriptRow]
    /// Which turn is running and which works a thread plan step.
    var checklists: ThreadTurnChecklists

    var body: some View {
        if rows.isEmpty {
            ContentUnavailableView("No messages", systemImage: "bubble.left.and.text.bubble.right",
                                   description: Text("This session has no stored messages yet."))
        } else {
            ThreadReadingScrollView(items: rows) { row in
                switch row {
                case .message(let message):
                    ThreadMessageRow(message: message)
                case .checklist(let checklist):
                    ThreadChecklistRow(
                        checklist: checklist,
                        isRunning: checklists.isRunning(checklist),
                        planStep: checklists.planStep(for: checklist)
                    )
                }
            }
        }
    }
}
