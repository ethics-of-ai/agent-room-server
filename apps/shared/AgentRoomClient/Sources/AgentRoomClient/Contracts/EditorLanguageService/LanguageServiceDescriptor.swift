import Foundation

public struct LanguageServiceDescriptor: Codable, Hashable, Sendable {
    public var id: String
    public var displayName: String
    public var configured: Bool
    public var enabled: Bool
    public var ready: Bool?
    public var languageIds: [String]
    public var featureKinds: [LanguageServiceFeatureKind]

    public init(
        id: String,
        displayName: String,
        configured: Bool,
        enabled: Bool,
        ready: Bool? = nil,
        languageIds: [String],
        featureKinds: [LanguageServiceFeatureKind]
    ) {
        self.id = id
        self.displayName = displayName
        self.configured = configured
        self.enabled = enabled
        self.ready = ready
        self.languageIds = languageIds
        self.featureKinds = featureKinds
    }

    private enum CodingKeys: String, CodingKey {
        case id, displayName, configured, enabled, ready, languageIds, featureKinds
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        displayName = try container.decode(String.self, forKey: .displayName)
        configured = try container.decode(Bool.self, forKey: .configured)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        ready = try container.decodeIfPresent(Bool.self, forKey: .ready)
        languageIds = try container.decode([String].self, forKey: .languageIds)
        featureKinds = try LanguageServiceFeatureKind.decodeKnown(from: container, forKey: .featureKinds)
    }
}
