import SwiftUI

struct ThreadSelectedDetail: View {
    var session: AgentSession
    var branch: String
    var rows: [ThreadTranscriptRow]
    var checklists: ThreadTurnChecklists
    var events: [AgentRoomEvent]
    var planState: ThreadPlanLoadState?
    var isCancelling: Bool
    var stopAction: () -> Void
    @State private var tab: ThreadContentTab = .transcript

    var body: some View {
        VStack(alignment: .leading, spacing: DashboardTheme.rowSpacing) {
            ThreadMetadataCard(session: session, branch: branch, isCancelling: isCancelling, stopAction: stopAction)
            Picker("Thread content", selection: $tab) {
                ForEach(ThreadContentTab.allCases) { tab in
                    Text(tab.title).tag(tab)
                }
            }
            .modifier(ThreadContentPickerStyle())
            ZStack {
                ThreadMessageListCard(rows: rows, checklists: checklists)
                    .hiddenInPlace(tab != .transcript)
                ThreadEventListCard(events: events)
                    .hiddenInPlace(tab != .events)
                ThreadPlanTab(state: planState)
                    .hiddenInPlace(tab != .plan)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
