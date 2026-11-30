import Foundation

/// A readable label for a plan status or reason this app does not know yet.
/// The plan types are open, so a newer backend's value shows as its own words
/// instead of failing or disappearing.
public enum ThreadPlanOpenValueLabel {
    public static func label(for rawValue: String) -> String {
        let words = rawValue.replacingOccurrences(of: "_", with: " ").trimmingCharacters(in: .whitespaces)
        guard let first = words.first else { return "Unknown" }
        return first.uppercased() + words.dropFirst()
    }
}
