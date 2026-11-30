import Foundation

/// A runner's own checklist for one turn: the short horizon beside the thread
/// plan. The stored read and the live `coding_plan_updated` event decode into
/// this one type, so a client replaces a turn's checklist whole from either.
public struct TurnChecklist: Codable, Hashable, Sendable, Identifiable {
    public var turnId: String
    public var explanation: String?
    public var items: [TurnChecklistItem]
    /// The runner reported more items than the backend stores. Only the stored
    /// read sets it; the live event carries no such flag.
    public var truncated: Bool
    /// When the backend stored it. Absent on a checklist built from a live
    /// event.
    public var updatedAt: String?

    public var id: String { turnId }

    public init(
        turnId: String,
        explanation: String? = nil,
        items: [TurnChecklistItem],
        truncated: Bool = false,
        updatedAt: String? = nil
    ) {
        self.turnId = turnId
        self.explanation = explanation
        self.items = items
        self.truncated = truncated
        self.updatedAt = updatedAt
    }

    /// The checklist a live `coding_plan_updated` carries, or nil for another
    /// event type or one with no turn id.
    public init?(livePayload payload: CodingAgentEventPayload) {
        guard payload.type == .planUpdated, let turnId = payload.turnId else { return nil }
        self.init(
            turnId: turnId,
            explanation: payload.explanation,
            items: (payload.plan ?? []).map { TurnChecklistItem(text: $0.step, status: TurnChecklistItemStatus(wireValue: $0.status)) }
        )
    }

    public var completedCount: Int { items.count(where: { $0.status.isDone }) }

    /// The position of the first item being worked on, if any.
    public var currentItemIndex: Int? { items.firstIndex { $0.status == .inProgress } }
}
