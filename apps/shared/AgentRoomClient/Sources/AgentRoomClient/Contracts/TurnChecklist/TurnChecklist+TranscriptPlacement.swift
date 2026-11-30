import Foundation

/// Where a turn's checklist sits in a transcript, the same in both apps.
extension TurnChecklist {
    /// The id of the checklist's transcript row.
    public var transcriptRowId: String { "checklist-\(turnId)" }

    /// `rows` in order, with each turn's checklist after that turn's last row.
    /// A checklist whose turn has no row yet, such as a running turn's, goes
    /// last. `turnId` reads the turn a row belongs to, and `wrap` makes the
    /// row a checklist is drawn as.
    public static func placing<Row>(
        _ checklists: [TurnChecklist],
        in rows: [Row],
        turnId: (Row) -> String?,
        wrap: (TurnChecklist) -> Row
    ) -> [Row] {
        guard !checklists.isEmpty else { return rows }
        var lastIndexByTurnId: [String: Int] = [:]
        for (index, row) in rows.enumerated() {
            if let turnId = turnId(row) { lastIndexByTurnId[turnId] = index }
        }
        var afterIndex: [Int: [TurnChecklist]] = [:]
        var trailing: [TurnChecklist] = []
        for checklist in checklists {
            if let index = lastIndexByTurnId[checklist.turnId] {
                afterIndex[index, default: []].append(checklist)
            } else {
                trailing.append(checklist)
            }
        }
        var placed: [Row] = []
        placed.reserveCapacity(rows.count + checklists.count)
        for (index, row) in rows.enumerated() {
            placed.append(row)
            placed.append(contentsOf: (afterIndex[index] ?? []).map(wrap))
        }
        placed.append(contentsOf: trailing.map(wrap))
        return placed
    }
}
