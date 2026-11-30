import type { AgentSessionTurn } from "../domain/models";
import type { AgentTurnChecklist } from "../domain/turnChecklist";

/** The most turns one checklist read returns. */
export const TURN_CHECKLIST_READ_LIMIT = 100;

export type StoredTurnChecklist = { turnId: string } & AgentTurnChecklist;

/**
 * A session's stored turn checklists, for the latest turns that reported one,
 * oldest first. Read from the in-memory turns, so a running turn's current
 * checklist is included.
 */
export function turnChecklistsForSession(turns: Iterable<AgentSessionTurn>, sessionId: string): StoredTurnChecklist[] {
  const checklists: StoredTurnChecklist[] = [];
  for (const turn of turns) {
    if (turn.sessionId === sessionId && turn.checklist) checklists.push({ turnId: turn.id, ...turn.checklist });
  }
  return checklists.slice(-TURN_CHECKLIST_READ_LIMIT);
}
