import Foundation

/// One item of a turn checklist.
public struct TurnChecklistItem: Codable, Hashable, Sendable {
    public var text: String
    public var status: TurnChecklistItemStatus

    public init(text: String, status: TurnChecklistItemStatus) {
        self.text = text
        self.status = status
    }
}
