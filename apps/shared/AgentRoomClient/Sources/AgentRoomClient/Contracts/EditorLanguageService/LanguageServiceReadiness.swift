import Foundation

public enum LanguageServiceReadiness: String, Codable, Hashable, Sendable {
    case ready
    case unavailable
    case ambiguousProject = "ambiguous_project"
    case projectNotFound = "project_not_found"
    case restarting
    case failed

    /// A readiness this client does not know decodes as `.failed`, which shows the service
    /// as unusable rather than failing the frame.
    public init(from decoder: any Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .failed
    }
}
