import Foundation

enum ThreadContentTab: String, CaseIterable, Identifiable {
    case transcript, events, plan
    var id: Self { self }
    var title: String { rawValue.capitalized }
}
