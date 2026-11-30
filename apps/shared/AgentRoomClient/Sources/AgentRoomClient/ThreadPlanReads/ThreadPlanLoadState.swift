import Foundation

/// What the client knows about one thread's plan. `none` is the only state
/// that means the thread has no plan; every failure has its own case so a view
/// never shows a failed read as an absent plan.
public enum ThreadPlanLoadState: Equatable, Sendable {
    /// One plan read for a session id, as a store is handed it.
    public typealias Read = @MainActor (String) async throws -> AgentSessionPlanResponse

    /// No read has finished since the thread was tracked or the backend changed.
    case loading
    case loaded(ThreadPlan)
    case none
    /// The backend predates plans.
    case unsupportedBackend
    /// `503`: the backend is resolving plan state. The store retries.
    case unavailable(String)
    case failed(String)

    public var plan: ThreadPlan? {
        if case .loaded(let plan) = self { return plan }
        return nil
    }

    /// Whether a surface offers to hide the plan: only a finished one.
    public var isHideable: Bool {
        plan?.status.isTerminal == true
    }

    /// The state a plan read produced.
    public init(response: AgentSessionPlanResponse) {
        self = response.plan.map(ThreadPlanLoadState.loaded) ?? .none
    }

    /// The state a failed plan read produced. Neither a route miss nor a `503`
    /// is an absent plan.
    public init(error: Error) {
        switch error {
        case AgentSessionPlanReadError.unsupportedBackend:
            self = .unsupportedBackend
        case AgentSessionPlanReadError.unavailable(let message):
            self = .unavailable(message)
        default:
            self = .failed(error.localizedDescription)
        }
    }

    /// The state one plan read left, whether it returned or threw.
    @MainActor
    public static func read(sessionId: String, using read: Read) async -> ThreadPlanLoadState {
        do {
            return ThreadPlanLoadState(response: try await read(sessionId))
        } catch {
            return ThreadPlanLoadState(error: error)
        }
    }

    /// Whether `change` needs a reread: it names another plan, or a newer
    /// revision of the one shown. Revisions compare only within one plan id,
    /// because a replacement plan starts again at 1.
    public func needsReread(for change: AgentPlanChangedEvent) -> Bool {
        guard let plan else { return true }
        return plan.id != change.planId || plan.revision < change.revision
    }
}
