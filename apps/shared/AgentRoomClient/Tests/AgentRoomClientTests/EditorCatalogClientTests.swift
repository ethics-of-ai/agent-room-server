import XCTest
@testable import AgentRoomClient

/// The catalog manifest fetch's conditional request.
final class EditorCatalogClientTests: XCTestCase {
    override func setUp() {
        super.setUp()
        CatalogURLProtocol.lastRequest = nil
        CatalogURLProtocol.statusCode = 200
        CatalogURLProtocol.body = Data()
    }

    private func client() throws -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CatalogURLProtocol.self]
        return APIClient(
            serverBaseURL: try XCTUnwrap(URL(string: "http://example.test")),
            authToken: "secret",
            urlSession: URLSession(configuration: configuration)
        )
    }

    func testACachedVersionIsSentAndA304IsUnchanged() async throws {
        CatalogURLProtocol.statusCode = 304
        let result = try await client().fetchEditorCatalog(cachedVersion: "abc")
        XCTAssertEqual(result, .unchanged)
        let request = try XCTUnwrap(CatalogURLProtocol.lastRequest)
        XCTAssertEqual(request.url?.absoluteString, "http://example.test/api/editor/catalog")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-None-Match"), "\"abc\"")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer secret")
    }

    func testWithoutACachedVersionTheManifestDecodes() async throws {
        CatalogURLProtocol.body = Data("""
            {"catalog":{"schemaVersion":2,"version":"v2","languageMap":{},"grammars":[],"themes":{},"textMateThemes":{}}}
            """.utf8)
        let result = try await client().fetchEditorCatalog()
        guard case .manifest(let manifest) = result else { return XCTFail("expected a manifest, got \(result)") }
        XCTAssertEqual(manifest.version, "v2")
        XCTAssertNil(CatalogURLProtocol.lastRequest?.value(forHTTPHeaderField: "If-None-Match"))
    }
}

private final class CatalogURLProtocol: URLProtocol {
    nonisolated(unsafe) static var lastRequest: URLRequest?
    nonisolated(unsafe) static var statusCode = 200
    nonisolated(unsafe) static var body = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lastRequest = request
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.statusCode, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
