import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import AgentRoomClient

/// Answers every request with one canned response and keeps the request, for
/// the contract tests that check a route's URL, auth and error mapping. Its
/// state is static, so the tests that use it must not run in parallel.
final class ContractStubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var request: URLRequest?
    nonisolated(unsafe) static var body: Data?
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var responseBody = Data()

    static func respond(status: Int, body: String) {
        request = nil
        self.body = nil
        self.status = status
        responseBody = Data(body.utf8)
    }

    /// A client whose requests this stub answers.
    static func makeClient() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ContractStubURLProtocol.self]
        return APIClient(
            serverBaseURL: URL(string: "http://example.test/base")!,
            authToken: "test-token",
            urlSession: URLSession(configuration: config)
        )
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.request = request
        Self.body = request.httpBody ?? request.httpBodyStream.map(Self.readAll)
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func readAll(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}
