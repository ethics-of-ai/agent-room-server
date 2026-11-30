import Foundation
import Observation

/// The selected thread's plan, read-only. The agent's tools own the plan; this
/// rereads `GET /api/agent-sessions/:id/plan` on the Threads poll when the
/// selection changes, an `agent_plan_changed` in the status snapshot names
/// another plan or a newer revision, polling resumes, the backend recovers,
/// or the selected turn settles. A `503` rereads on the next poll. The
/// reread rules and read outcomes are the shared ones visionOS uses.
@MainActor
@Observable
final class SelectedThreadPlanStore {
    typealias Read = ThreadPlanLoadState.Read

    private(set) var sessionId: String?
    private(set) var state: ThreadPlanLoadState?
    @ObservationIgnored private let reads = KeyedReadCoalescer()
    @ObservationIgnored private var wasRunning = false
    @ObservationIgnored private var lastTurnCount: Int?

    /// One poll tick for the thread selected now, or nil for none.
    func sync(
        session: AgentSession?,
        events: [AgentRoomEvent],
        forceRead: Bool,
        read: Read
    ) async {
        guard let session else {
            sessionId = nil
            state = nil
            reads.reset()
            return
        }
        let isRunning = session.threadIsRunning
        var needsRead = forceRead
        if session.id != sessionId {
            reads.reset()
            sessionId = session.id
            state = .loading
            needsRead = true
        } else if !isRunning && (wasRunning || session.turnCount != lastTurnCount) {
            // A whole turn can start and settle between polls, including while the app sleeps.
            needsRead = true
        }
        wasRunning = isRunning
        lastTurnCount = session.turnCount
        if case .unavailable = state {
            needsRead = true
        }
        if let state, !needsRead {
            if let latest = events.lazy.reversed().compactMap(AgentPlanChangedEvent.init(event:))
                .first(where: { $0.sessionId == session.id }) {
                needsRead = state.needsReread(for: latest)
            }
        }
        guard needsRead else { return }
        let sessionId = session.id
        await reads.read(sessionId) {
            await ThreadPlanLoadState.read(sessionId: sessionId, using: read)
        } apply: { outcome in
            guard self.sessionId == sessionId else { return false }
            state = outcome
            return true
        }
    }
}
