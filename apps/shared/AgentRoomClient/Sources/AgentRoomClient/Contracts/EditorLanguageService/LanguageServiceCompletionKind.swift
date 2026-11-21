import Foundation

public enum LanguageServiceCompletionKind: String, Codable, Hashable, Sendable {
    case text, method, function, constructor, field, variable, `class`, interface, module
    case property, value, `enum`, keyword, file, reference, folder, constant, `struct`, event
    case `operator`, other
    case enumMember = "enum_member"
    case typeParameter = "type_parameter"

    /// A kind this client does not know decodes as `.other`.
    public init(from decoder: any Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
}
