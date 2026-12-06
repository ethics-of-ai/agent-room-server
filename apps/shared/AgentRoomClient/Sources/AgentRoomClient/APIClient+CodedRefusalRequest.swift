import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

extension APIClient {
    /// Same URL, bearer and JSON conventions as the generic request path, for
    /// the routes whose refusals the generic path would fold into a plain
    /// message: the sketch and child-thread routes, whose refusals carry a
    /// `code`, and the plan and checklist reads, which tell a route miss from
    /// the route's own `404`. It lives here because `APIClient.swift` sits at
    /// its recorded size ceiling. `refusal` turns a non-2xx status and its
    /// body, when that decodes, into the error thrown.
    func codedRefusalRequest<T: Decodable>(
        _ pathSegments: [String],
        method: String = "GET",
        body: Data? = nil,
        queryItems: [URLQueryItem] = [],
        refusal: (_ statusCode: Int, _ body: CodedRefusalBody?) -> Error
    ) async throws -> T {
        var request = URLRequest(url: try url(pathSegments: pathSegments, queryItems: queryItems))
        request.httpMethod = method
        if !authToken.isEmpty {
            request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (data, response) = try await urlSession.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        guard (200..<300).contains(http.statusCode) else {
            throw refusal(http.statusCode, try? JSONDecoder().decode(CodedRefusalBody.self, from: data))
        }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIClientError.invalidResponse("Backend response did not match the expected shape.")
        }
    }

    /// Request a route that older backends may not expose yet.
    ///
    /// Returns `nil` on Fastify's route-miss `404` while still throwing
    /// `APIClientError.unauthorized` on `401` and `APIClientError.server` on
    /// other non-2xx responses (including a route's own `404`).
    func optionalRouteRequest<T: Decodable>(
        _ pathSegments: [String],
        method: String = "GET",
        body: Data? = nil,
        queryItems: [URLQueryItem] = []
    ) async throws -> T? {
        do {
            let response: T = try await codedRefusalRequest(
                pathSegments,
                method: method,
                body: body,
                queryItems: queryItems
            ) { statusCode, decoded in
                switch statusCode {
                case 401:
                    return APIClientError.unauthorized
                case 404 where decoded?.isRouteMiss == true:
                    return RouteMiss()
                default:
                    return APIClientError.server(
                        decoded?.error ?? decoded?.message ?? "Backend returned HTTP \(statusCode)."
                    )
                }
            }
            return response
        } catch is RouteMiss {
            return nil
        }
    }

    private struct RouteMiss: Error {}
}
