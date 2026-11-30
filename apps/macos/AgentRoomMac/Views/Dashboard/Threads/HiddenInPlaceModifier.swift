import SwiftUI

/// Hides a view without removing it, so it keeps its state, such as a reading
/// position, while another view shows in its place. A hidden view takes no
/// clicks, no keyboard focus, and is skipped by VoiceOver.
private struct HiddenInPlaceModifier: ViewModifier {
    var isHidden: Bool

    func body(content: Content) -> some View {
        content
            .opacity(isHidden ? 0 : 1)
            .allowsHitTesting(!isHidden)
            .disabled(isHidden)
            .accessibilityHidden(isHidden)
    }
}

extension View {
    func hiddenInPlace(_ isHidden: Bool) -> some View {
        modifier(HiddenInPlaceModifier(isHidden: isHidden))
    }
}
