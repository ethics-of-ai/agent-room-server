import SwiftUI

/// One turn's checklist in the Threads transcript, after the turn's last
/// message. Expanded while the turn runs; collapsed to one progress row once
/// it settles, as in visionOS. Item text is the runner's own, shown verbatim.
struct ThreadChecklistRow: View {
    var checklist: TurnChecklist
    var isRunning: Bool
    /// The running thread plan step this turn works, when it does.
    var planStep: String?

    @State private var isExpanded: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(checklist: TurnChecklist, isRunning: Bool, planStep: String? = nil) {
        self.checklist = checklist
        self.isRunning = isRunning
        self.planStep = planStep
        _isExpanded = State(initialValue: isRunning)
    }

    var body: some View {
        DisclosureGroup(isExpanded: $isExpanded) {
            VStack(alignment: .leading, spacing: 6) {
                if let explanation = checklist.explanation, !explanation.isEmpty {
                    Text(explanation)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
                ForEach(checklist.items.indices, id: \.self) { index in
                    ThreadChecklistItemRow(item: checklist.items[index], isRunning: isRunning)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 6)
        } label: {
            header
        }
        .padding(12)
        .innerSurface()
        .animation(reduceMotion ? nil : .snappy, value: isExpanded)
        .onChange(of: isRunning) { _, running in
            isExpanded = running
        }
        .accessibilityElement(children: .contain)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Label("Checklist", systemImage: "checklist")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.purple)
                Spacer(minLength: 8)
                Text(TurnChecklistSummary.progress(for: checklist, isRunning: isRunning))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let planStep {
                Text(TurnChecklistSummary.planStepLabel(planStep))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if checklist.truncated {
                Text(TurnChecklistSummary.truncationNote)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// One checklist item, spoken as its status and then its text.
private struct ThreadChecklistItemRow: View {
    var item: TurnChecklistItem
    var isRunning: Bool

    private var isCurrent: Bool { isRunning && item.status == .inProgress }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: TurnChecklistSummary.systemImage(item.status))
                .foregroundStyle(item.status.isDone ? AnyShapeStyle(.green) : AnyShapeStyle(.secondary))
                .accessibilityHidden(true)
            Text(item.text)
                .font(isCurrent ? .callout.weight(.semibold) : .callout)
                .foregroundStyle(item.status.isDone || isCurrent ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(TurnChecklistSummary.itemLabel(item, isRunning: isRunning)))
    }
}
