import Foundation

extension APIClient {
    /// Fetches the editor language catalog's manifest. With `cachedVersion`, it sends that
    /// version as `If-None-Match` and returns `.unchanged` when the backend answers 304, so a
    /// catalog the client already holds is not sent again.
    public func fetchEditorCatalog(cachedVersion: String? = nil) async throws -> EditorCatalogFetch {
        var request = URLRequest(url: try url(pathSegments: ["api", "editor", "catalog"]))
        // A cached 200 from URLSession's own cache would hide the 304.
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if !authToken.isEmpty {
            request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        }
        if let cachedVersion {
            request.setValue("\"\(cachedVersion)\"", forHTTPHeaderField: "If-None-Match")
        }
        let (data, response) = try await urlSession.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if http.statusCode == 304 { return .unchanged }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw APIClientError.unauthorized }
            throw APIClientError.server("Backend returned HTTP \(http.statusCode).")
        }
        do {
            return .manifest(try JSONDecoder().decode(EditorCatalogResponse.self, from: data).catalog)
        } catch {
            throw APIClientError.invalidResponse("Backend response did not match the expected shape.")
        }
    }
}
