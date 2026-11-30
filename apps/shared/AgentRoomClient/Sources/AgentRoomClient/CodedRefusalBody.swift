import Foundation

/// The fields a route's refusal body may carry beside its HTTP status: the
/// backend's `error` text and `code`, a sketch conflict's `currentRevision`,
/// and the `message` and `statusCode` of Fastify's own replies, such as a
/// route miss.
struct CodedRefusalBody: Decodable {
    var error: String?
    var code: String?
    var currentRevision: Int?
    var message: String?
    var statusCode: Int?

    /// Fastify's own reply to a route it does not have, which is how a
    /// backend older than the route answers. It carries `statusCode` and a
    /// "Route GET:…" message; a route's own `404` carries only `error`.
    var isRouteMiss: Bool {
        statusCode == 404 && message?.hasPrefix("Route ") == true
    }
}
