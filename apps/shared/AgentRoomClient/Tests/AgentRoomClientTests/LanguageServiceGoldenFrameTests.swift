import Foundation
import XCTest
@testable import AgentRoomClient

/// The golden frames in `apps/backend/test/fixtures/languageServiceFrames`, which the
/// backend's zod schemas also parse: each server frame decodes and each client frame encodes
/// back to the same JSON.
final class LanguageServiceGoldenFrameTests: XCTestCase {
    private static let framesDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()
        .appending(path: "../../../../backend/test/fixtures/languageServiceFrames")
        .standardizedFileURL

    private func data(_ name: String) throws -> Data {
        try Data(contentsOf: Self.framesDirectory.appending(path: name))
    }

    /// The same JSON, compared as objects so key order and spacing don't matter.
    private func assertSameJSON(_ encoded: Data, _ name: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let expected = try JSONSerialization.jsonObject(with: data(name)) as? NSDictionary
        let actual = try JSONSerialization.jsonObject(with: encoded) as? NSDictionary
        XCTAssertEqual(actual, expected, name, file: file, line: line)
    }

    func testEveryServerFrameDecodesAndEncodesTheSameJSON() throws {
        for name in ["server-status.json", "server-diagnostics.json", "server-response.json", "server-error.json"] {
            let frame = try JSONDecoder().decode(LanguageServiceServerFrame.self, from: data(name))
            if case .unknown = frame { XCTFail("\(name) decoded as unknown") }
            try assertSameJSON(try JSONEncoder().encode(frame), name)
        }
    }

    func testEveryClientFrameEncodesToItsGoldenJSON() throws {
        let frames: [(String, LanguageServiceClientFrame)] = [
            ("client-open.json", .open(path: "Sources/App.swift", languageId: "swift", clientVersion: 1, text: "let value = 1\n")),
            ("client-change.json", .change(clientVersion: 2, text: "let value = 2\n")),
            ("client-request.json", .request(
                requestId: "editor-request-1",
                clientVersion: 2,
                kind: .completion,
                position: LanguageServicePosition(line: 0, character: 4),
                range: nil
            )),
            ("client-cancel.json", .cancel(requestId: "editor-request-1")),
            ("client-close.json", .close),
        ]
        for (name, frame) in frames {
            try assertSameJSON(try JSONEncoder().encode(frame), name)
        }
    }

    func testTheRegistryProjectionDecodes() throws {
        let catalog = try JSONDecoder().decode(LanguageServiceCatalog.self, from: data("registry.json"))
        XCTAssertEqual(catalog.protocolVersion, 1)
        XCTAssertEqual(catalog.services.first?.featureKinds, LanguageServiceFeatureKind.allCases)
    }
}
