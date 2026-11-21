import Foundation

/// What `GET /api/editor/catalog` answered: the manifest, or that the caller's cached
/// version is still current.
public enum EditorCatalogFetch: Hashable, Sendable {
    /// The backend answered 304 to the cached version's `If-None-Match`.
    case unchanged
    case manifest(EditorCatalogManifest)
}
