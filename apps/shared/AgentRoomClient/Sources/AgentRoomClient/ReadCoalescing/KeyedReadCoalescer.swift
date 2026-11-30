import Foundation

/// The read discipline the plan stores of both apps, the visionOS child-thread
/// store and the macOS Threads transcript share, keyed by session id. Views
/// count their claims on a key, so one view leaving never drops state another
/// still shows. A key has at most one read in flight, and
/// a trigger that arrives during a read queues one more instead of starting a
/// second, so a response never overwrites a newer one. `reset()` starts a new
/// epoch, and a read from an older epoch is dropped when it returns.
@MainActor
public final class KeyedReadCoalescer {
    /// Advanced by `reset()`; work a store schedules itself, such as a retry,
    /// compares it the same way.
    public private(set) var epoch = 0
    private var claims: [String: Int] = [:]
    private var inFlight: Set<String> = []
    private var queued: Set<String> = []

    public init() {}

    /// Counts one view's claim on `key`.
    public func claim(_ key: String) {
        claims[key, default: 0] += 1
    }

    /// Releases one claim. True when none are left, so the caller drops the
    /// key's state; a queued reread goes with it.
    public func release(_ key: String) -> Bool {
        let remaining = (claims[key] ?? 0) - 1
        guard remaining <= 0 else {
            claims[key] = remaining
            return false
        }
        claims[key] = nil
        queued.remove(key)
        return true
    }

    /// Fetches and applies until no trigger is queued. A call while a read of
    /// `key` is in flight queues one more and returns at once. `apply` runs
    /// only in the epoch the read started in, and returns false to stop, as
    /// when the key's state was dropped meanwhile. Returns true when the reads
    /// ran to the end in the current epoch.
    @discardableResult
    public func read<Value>(_ key: String, fetch: () async -> Value, apply: (Value) -> Bool) async -> Bool {
        guard !inFlight.contains(key) else {
            queued.insert(key)
            return false
        }
        inFlight.insert(key)
        let readEpoch = epoch
        repeat {
            queued.remove(key)
            let value = await fetch()
            // `reset()` already cleared what this read held.
            guard readEpoch == epoch else { return false }
            guard apply(value) else {
                inFlight.remove(key)
                return false
            }
        } while queued.contains(key)
        inFlight.remove(key)
        return true
    }

    /// Drops every read in flight or queued; claims stay, since the views do.
    public func reset() {
        epoch += 1
        inFlight.removeAll()
        queued.removeAll()
    }
}
