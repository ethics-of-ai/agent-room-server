import Foundation

/// One row of the Threads transcript: a stored message, or a turn's checklist
/// after that turn's last message.
enum ThreadTranscriptRow: Identifiable, Equatable {
    case message(AgentSessionMessage)
    case checklist(TurnChecklist)

    var id: String {
        switch self {
        case .message(let message): message.id
        case .checklist(let checklist): checklist.transcriptRowId
        }
    }

    /// Messages in order, each turn's checklist after its last message. A
    /// checklist whose turn has no message yet, such as a running turn's,
    /// goes last.
    static func rows(messages: [AgentSessionMessage], checklists: [TurnChecklist]) -> [ThreadTranscriptRow] {
        TurnChecklist.placing(checklists, in: messages.map(ThreadTranscriptRow.message), turnId: \.turnId, wrap: ThreadTranscriptRow.checklist)
    }

    private var turnId: String? {
        switch self {
        case .message(let message): message.turnId
        case .checklist: nil
        }
    }
}
