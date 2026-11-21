import Foundation

public enum LanguageServiceFeatureKind: String, Codable, CaseIterable, Hashable, Sendable {
    case completion
    case hover
    case definition
    case documentSymbols = "document_symbols"
    case semanticTokens = "semantic_tokens"

    /// Decodes a server's feature-kind list, dropping kinds this client does not know, so a
    /// newer backend's feature never fails the frame it rides in.
    static func decodeKnown<Key: CodingKey>(
        from container: KeyedDecodingContainer<Key>,
        forKey key: Key
    ) throws -> [LanguageServiceFeatureKind] {
        try container.decode([String].self, forKey: key).compactMap(LanguageServiceFeatureKind.init(rawValue:))
    }
}
