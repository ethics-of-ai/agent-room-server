import Foundation

/// A turn checklist item's status. The backend sends `pending`, `in_progress`
/// or `completed`, but the wire field is an open string, so any other value
/// decodes as `other` and reads as not done.
public enum TurnChecklistItemStatus: Hashable, Sendable {
    case pending
    case inProgress
    case completed
    case other(String)

    public init(wireValue: String) {
        switch wireValue {
        case "pending": self = .pending
        case "in_progress": self = .inProgress
        case "completed": self = .completed
        default: self = .other(wireValue)
        }
    }

    public var wireValue: String {
        switch self {
        case .pending: "pending"
        case .inProgress: "in_progress"
        case .completed: "completed"
        case .other(let value): value
        }
    }

    public var isDone: Bool { self == .completed }
}

extension TurnChecklistItemStatus: Codable {
    public init(from decoder: Decoder) throws {
        self.init(wireValue: try decoder.singleValueContainer().decode(String.self))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(wireValue)
    }
}
