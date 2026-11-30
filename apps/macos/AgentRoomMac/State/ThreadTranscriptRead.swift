import Foundation
import Observation

/// One transcript endpoint. Messages and checklists publish and retry independently.
@MainActor
@Observable
final class ThreadTranscriptRead<Value: Equatable> {
    private(set) var valuesBySessionID: [String: Value] = [:]
    private let reads = KeyedReadCoalescer()
    @ObservationIgnored private var lastSyncKey: String?

    func resetSelection() {
        reads.reset()
        lastSyncKey = nil
    }

    func refresh(
        for id: String,
        selection: () -> AgentSession?,
        load: () async throws -> Value,
        didRead: (Error?) -> Void = { _ in }
    ) async {
        await reads.read(id) { () -> (key: String, result: Result<Value, Error>)? in
            guard let session = selection(), session.id == id else { return nil }
            let key = "\(session.updatedAt):\(session.status)"
            guard session.threadIsRunning || lastSyncKey != key else { return nil }
            do {
                return (key, .success(try await load()))
            } catch {
                return (key, .failure(error))
            }
        } apply: { read in
            guard !Task.isCancelled, selection()?.id == id else { return false }
            guard let read else { return true }
            switch read.result {
            case .success(let value):
                if valuesBySessionID[id] != value { valuesBySessionID[id] = value }
                lastSyncKey = read.key
                didRead(nil)
            case .failure(let error):
                lastSyncKey = nil
                didRead(error)
            }
            return true
        }
    }
}
