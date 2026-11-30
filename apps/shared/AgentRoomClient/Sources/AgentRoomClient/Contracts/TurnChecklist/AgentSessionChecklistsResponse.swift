import Foundation

/// `GET /api/agent-sessions/:id/checklists`: the latest 100 turns that stored a
/// checklist, oldest first.
public struct AgentSessionChecklistsResponse: Codable, Hashable, Sendable {
    public var checklists: [TurnChecklist]

    public init(checklists: [TurnChecklist]) {
        self.checklists = checklists
    }
}
