import Foundation

/// A plan read failure whose message is already redacted for display.
public struct ThreadPlanReadFailure: LocalizedError, Equatable {
    public let message: String

    public init(message: String) {
        self.message = message
    }

    public var errorDescription: String? { message }
}
