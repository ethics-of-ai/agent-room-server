import SwiftUI

struct RunnerSettingsPane: View {
    @Environment(BackendSupervisor.self) private var supervisor
    @State private var runnerKind = ManagedBackendSettings.defaultRunnerKind
    @State private var codexReasoningEffort = ""
    @State private var codexSandboxEnabled = false

    var body: some View {
        Form {
            Section("Default Runner") {
                // The runners the backend registers, not a list compiled in here.
                // `includingSelection` keeps a value the file already holds on the
                // menu even when the catalog does not list it. While the backend
                // is stopped the floor is all this app has, and a picker that
                // silently dropped the operator's own setting would rewrite it on
                // the next change.
                Picker("Default runner", selection: $runnerKind) {
                    ForEach(supervisor.runnerCatalog.includingSelection(runnerKind)) { runner in
                        Text(runner.displayName).tag(runner.runnerKind)
                    }
                }
                .disabled(supervisor.isSettingEnvironmentLocked(.runnerKind))
                .onChange(of: runnerKind) { _, newValue in
                    guard newValue != supervisor.displayedRunnerKind else { return }
                    supervisor.updateRunnerKind(newValue)
                }
                SettingsCaption(text: "New sessions use this runner unless a client chooses another. The change applies after the next backend restart.", systemImage: "cpu")
                SettingsCaption(text: "Claude Code uses the Mac user's Claude login. Review its permission mode before using an unfamiliar workspace.")
                ManagedSettingFootnote(key: .runnerKind)
            }

            // The public catalog supplies runner identity and runtime status.
            // Bundled descriptors supply trusted local bootstrap controls.
            ForEach(supervisor.runnerSettingsDescriptors) { runner in
                RunnerBootstrapSection(
                    runner: runner,
                    descriptor: supervisor.runnerBootstrapDescriptor(for: runner.runnerKind)
                )
            }
            Section {
                SettingsCaption(text: "Executable paths and arguments stay in Keychain and apply after the next backend restart.", systemImage: "terminal")
                SettingsCaption(text: "Codex and Claude Code pickers list the models their CLI reports. If a new model is missing, update that CLI, then restart the backend. Claude Code without a CLI path uses the CLI bundled with AgentRoom, which updates with the app.", systemImage: "arrow.down.circle")
                SettingsCaption(text: "Setup checks inspect this Mac and work while the backend is stopped. Runtime status appears above after the backend probes a runner.", systemImage: "stethoscope")
            }

            Section("Codex Defaults") {
                Picker("Reasoning effort", selection: $codexReasoningEffort) {
                    Text("Backend default").tag("")
                    ForEach(ManagedBackendSettings.reasoningEffortValues, id: \.self) { effort in
                        Text(effort.capitalized).tag(effort)
                    }
                }
                .disabled(supervisor.isSettingEnvironmentLocked(.codexReasoningEffort))
                .onChange(of: codexReasoningEffort) { _, newValue in
                    guard newValue != (supervisor.displayedCodexReasoningEffort ?? "") else { return }
                    supervisor.updateCodexReasoningEffort(newValue.isEmpty ? nil : newValue)
                }
                ManagedSettingFootnote(key: .codexReasoningEffort)
                SettingsCaption(text: "Lives in the shared backend settings file, so paired clients can read and change it. Applies on the next backend launch.", systemImage: "gauge.with.dots.needle.33percent")
            }

            Section("Codex Access") {
                Toggle("Sandbox Codex turns", isOn: $codexSandboxEnabled)
                    .disabled(supervisor.isSettingEnvironmentLocked(.codexSandboxMode))
                    .onChange(of: codexSandboxEnabled) { _, newValue in
                        guard newValue != supervisor.displayedCodexSandboxEnabled else { return }
                        supervisor.updateCodexSandboxEnabled(newValue)
                    }
                SettingsCaption(text: "Off, Codex has full access to this Mac and the network, like Claude Code. On, it can write only inside the workspace and cannot commit, and it has no network unless the settings file turns Codex network access on. Applies to future backend launches.", systemImage: "lock.shield")
                ManagedSettingFootnote(key: .codexSandboxMode)
            }

            // Everything above is a setting this build compiled in. A runner the
            // backend registers brings its own, and they are in the same file.
            // Those settings are shown rather than silently carried.
            PreservedSettingsSection()

            ManagedSettingsFileSection()
        }
        .formStyle(.grouped)
        .onAppear(perform: loadManagedSettings)
        .onChange(of: supervisor.managedSettings) { _, _ in
            loadManagedSettings()
        }
        .onChange(of: supervisor.backendSettingsMetadata) { _, _ in
            loadManagedSettings()
        }
    }

    /// Reloads changes made in Advanced, by a paired client, or by reset.
    private func loadManagedSettings() {
        runnerKind = supervisor.displayedRunnerKind
        codexReasoningEffort = supervisor.displayedCodexReasoningEffort ?? ""
        codexSandboxEnabled = supervisor.displayedCodexSandboxEnabled
    }
}
