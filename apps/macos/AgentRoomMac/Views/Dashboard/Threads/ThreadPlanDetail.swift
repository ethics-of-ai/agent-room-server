import SwiftUI

/// A loaded thread plan: objective, completion criteria, status with any pause
/// reason and resume note, and each step with its outcome or blocker. Plan
/// text is model-authored and shown verbatim. Status words are the shared
/// ones visionOS uses; an unknown status shows its raw value as words.
struct ThreadPlanDetail: View {
    var plan: ThreadPlan

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: DashboardTheme.rowSpacing) {
                VStack(alignment: .leading, spacing: DashboardTheme.elementSpacing) {
                    Text(plan.objective)
                        .font(.title3.weight(.semibold))
                    LabeledContent("Status", value: statusLine)
                    LabeledContent("Done when", value: plan.completionCriteria)
                    if let resumeNote = plan.resumeNote, !resumeNote.isEmpty {
                        LabeledContent("Resume note", value: resumeNote)
                    }
                    if let summary = plan.summary, !summary.isEmpty {
                        LabeledContent("Summary", value: summary)
                    }
                }
                .padding(12)
                .innerSurface()

                ForEach(plan.steps.indices, id: \.self) { index in
                    ThreadPlanStepRow(
                        number: index + 1,
                        step: plan.steps[index],
                        isCurrent: plan.currentStepIndex == index
                    )
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var statusLine: String {
        guard let pauseReason = plan.pauseReason else { return plan.status.label }
        return "\(plan.status.label). \(pauseReason.label)."
    }
}

private struct ThreadPlanStepRow: View {
    var number: Int
    var step: ThreadPlanStep
    var isCurrent: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(number).")
                    .font(.callout.monospacedDigit())
                    .foregroundStyle(.secondary)
                Text(step.description)
                    .font(isCurrent ? .callout.weight(.semibold) : .callout)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(step.status.label)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let outcome = step.outcome, !outcome.isEmpty {
                Text(outcome)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let blocker = step.lastBlocker, !blocker.isEmpty {
                Label(blocker, systemImage: "exclamationmark.octagon")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
        }
        .padding(12)
        .innerSurface()
        .accessibilityElement(children: .combine)
    }
}
