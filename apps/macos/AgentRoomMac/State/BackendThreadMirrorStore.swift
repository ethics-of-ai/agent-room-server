import Foundation
import Observation

@MainActor
@Observable
final class BackendThreadMirrorStore {
    private(set) var status: StatusSnapshot?
    private(set) var sessions: [AgentSession] = []
    private let messageRead = ThreadTranscriptRead<[AgentSessionMessage]>()
    private let checklistRead = ThreadTranscriptRead<[TurnChecklist]>()
    var messagesBySessionID: [String: [AgentSessionMessage]] { messageRead.valuesBySessionID }
    /// Each turn's stored checklist, read beside the transcript. The read
    /// includes a running turn's current checklist, so no live merge is needed.
    var checklistsBySessionID: [String: [TurnChecklist]] { checklistRead.valuesBySessionID }
    /// The selected thread's plan, for the Plan tab.
    private let planStore = SelectedThreadPlanStore()
    var selectedPlanState: ThreadPlanLoadState? {
        selectedSession?.id == planStore.sessionId ? planStore.state : nil
    }
    private(set) var isRefreshing = false
    private(set) var lastError: String?
    private(set) var lastRefreshedAt: Date?
    private(set) var cancellingSessionIDs: Set<String> = []
    private var selection = ThreadSelectionState()
    var selectedSessionID: String? {
        get { selection.id }
        set {
            guard let newValue, newValue != selection.id else { return }
            selection.select(newValue)
            messageRead.resetSelection()
            checklistRead.resetSelection()
        }
    }
    @ObservationIgnored private var pollingResumed = false

    var selectedSession: AgentSession? {
        guard let selectedSessionID else {
            return nil
        }
        return sessions.first { $0.id == selectedSessionID }
    }

    /// The selected thread's transcript rows: messages, each turn's checklist
    /// after its last message.
    var selectedTranscriptRows: [ThreadTranscriptRow] {
        guard let selectedSessionID else {
            return []
        }
        return ThreadTranscriptRow.rows(
            messages: messagesBySessionID[selectedSessionID] ?? [],
            checklists: checklistsBySessionID[selectedSessionID] ?? []
        )
    }

    /// What the transcript needs to draw the selected thread's checklists:
    /// which turn is running and which works a thread plan step.
    var selectedTurnChecklists: ThreadTurnChecklists {
        let session = selectedSession
        return ThreadTurnChecklists(
            checklists: session.flatMap { checklistsBySessionID[$0.id] } ?? [],
            runningTurnId: session?.threadIsRunning == true ? session?.activeTurnId : nil,
            plan: selectedPlanState?.plan
        )
    }

    var selectedEvents: [AgentRoomEvent] {
        guard let selectedSessionID else {
            return []
        }
        return status?.recentEvents.filter { $0.sessionId == selectedSessionID } ?? []
    }

    /// The Threads list rows for the sessions a search and filter leave, each
    /// child under its parent; see `ThreadListRow`.
    func listRows(showing visible: [AgentSession]) -> [ThreadListRow] {
        ThreadListRow.rows(visible: visible, all: sessions)
    }

    var runningCount: Int {
        sessions.filter(\.threadIsRunning).count
    }

    var failedCount: Int {
        sessions.filter { ThreadStatusFilter.failed.matches($0) }.count
    }

    var idleCount: Int {
        sessions.filter { ThreadStatusFilter.idle.matches($0) }.count
    }

    var totalTokens: Int {
        // No session-level fallback: `contextWindowUsedTokens` is live context
        // occupancy (latest request footprint), not a cumulative total.
        status?.metrics.totalTokens ?? 0
    }

    func runPolling(using makeClient: @MainActor @escaping () -> APIClient) async {
        pollingResumed = true
        await refresh(using: makeClient())
        while !Task.isCancelled {
            do {
                try await Task.sleep(for: .seconds(3))
            } catch {
                break
            }
            await refresh(using: makeClient())
        }
    }

    func refresh(using client: APIClient) async {
        guard !isRefreshing else {
            return
        }

        isRefreshing = true
        defer { isRefreshing = false }
        let reconnected = lastError != nil

        do {
            async let statusTask: StatusSnapshot = client.fetchStatus()
            async let sessionsTask: AgentSessionListResponse = client.fetchAgentSessions()
            let (loadedStatus, sessionResponse) = try await (statusTask, sessionsTask)
            guard !Task.isCancelled else { return }
            // Assign only on change: an unconditional assignment fires
            // observation on every 3 s tick even when the backend is idle,
            // re-rendering every card that reads these.
            if status != loadedStatus {
                status = loadedStatus
            }
            let sortedSessions = Self.sortedSessions(sessionResponse.sessions)
            if sessions != sortedSessions {
                sessions = sortedSessions
            }
            reconcileSelection()
            lastRefreshedAt = Date.now
            if lastError != nil {
                lastError = nil
            }

            let needsPlanRead = pollingResumed || reconnected
            pollingResumed = false
            await refreshSelectedThread(using: client, forcePlanRead: needsPlanRead)
        } catch {
            guard !Task.isCancelled else { return }
            lastError = error.localizedDescription
        }
    }

    func refreshSelectedThread(using client: APIClient, forcePlanRead: Bool = false) async {
        let session = selectedSession
        async let messages: Void = refreshMessages(for: session?.id, using: client)
        async let checklists: Void = refreshChecklists(for: session?.id, using: client)
        await planStore.sync(session: session, events: status?.recentEvents ?? [], forceRead: forcePlanRead) {
            try await client.fetchAgentSessionPlan(sessionId: $0)
        }
        _ = await (messages, checklists)
    }

    func cancelSelectedSession(using client: APIClient) async {
        guard let session = selectedSession, session.threadIsRunning else {
            return
        }

        cancellingSessionIDs.insert(session.id)
        defer { cancellingSessionIDs.remove(session.id) }

        do {
            let updatedSession = try await client.cancelAgentSession(sessionId: session.id)
            upsert(updatedSession)
            lastError = nil
            await refresh(using: client)
        } catch {
            lastError = error.localizedDescription
        }
    }

    func isCancelling(_ session: AgentSession) -> Bool {
        cancellingSessionIDs.contains(session.id)
    }

    private func refreshMessages(for id: String?, using client: APIClient) async {
        guard let id else { return }
        await messageRead.refresh(for: id, selection: { selectedSession }) {
            try await client.fetchAgentSessionMessages(sessionId: id).messages
        } didRead: { error in
            let message = error?.localizedDescription
            if lastError != message { lastError = message }
        }
    }

    private func refreshChecklists(for id: String?, using client: APIClient) async {
        guard let id else { return }
        await checklistRead.refresh(for: id, selection: { selectedSession }) {
            try await client.fetchAgentSessionChecklists(sessionId: id)
        }
    }

    private func reconcileSelection() {
        selection.reconcile(availableIDs: sessions.map(\.id))
    }

    private func upsert(_ session: AgentSession) {
        if let index = sessions.firstIndex(where: { $0.id == session.id }) {
            sessions[index] = session
        } else {
            sessions.append(session)
        }
        sessions = Self.sortedSessions(sessions)
    }

    private static func sortedSessions(_ sessions: [AgentSession]) -> [AgentSession] {
        sessions.sorted { lhs, rhs in
            lhs.updatedAt > rhs.updatedAt
        }
    }
}
