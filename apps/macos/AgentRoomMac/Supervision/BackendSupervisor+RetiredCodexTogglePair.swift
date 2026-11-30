import Foundation

extension BackendSupervisor {
    /// One-time bridge to the Codex full-access default. The retired "Allow
    /// fetch, pull, and push" toggle wrote both Codex keys in both states, and a
    /// file value beats a backend default. Its off pair, `workspace-write` and
    /// network off, would keep an upgraded install sandboxed without anyone
    /// having chosen that. Its on pair, full access and network on, would leave
    /// the network open inside a sandbox turned on later. Either pair is cleared
    /// once. The marker keeps a later "Sandbox Codex turns" choice, which can
    /// leave the off pair in the file, from being cleared again.
    func clearRetiredCodexTogglePairOnce(markingIn defaults: UserDefaults) {
        guard managedSettingsIssue == nil, !defaults.bool(forKey: Self.retiredCodexTogglePairClearedKey) else {
            return
        }
        if managedSettings.holdsRetiredCodexTogglePair {
            updateManagedSettings(
                describedAs: "Codex now runs with full access by default. Cleared the sandbox and network values the "
                    + "retired Git network toggle wrote; turn on Sandbox Codex Turns in Runner settings to confine "
                    + "Codex again."
            ) { $0.clearRetiredCodexTogglePair() }
            // A failed write leaves the pair in place. Try again next launch.
            guard !managedSettings.holdsRetiredCodexTogglePair else { return }
        }
        defaults.set(true, forKey: Self.retiredCodexTogglePairClearedKey)
    }

    /// The stored name predates this one and stays, so an install that has
    /// already cleared the pair does not clear it again.
    private static let retiredCodexTogglePairClearedKey = "codexFullAccessDefaultMigrated"
}
